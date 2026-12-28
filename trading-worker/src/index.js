import { evaluateDailyLossLimit } from "./risk.js";
import { validateTelemetryV2 } from "./telemetry.js";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_TOKEN_LENGTH = 4096;
const MAX_TOKEN_LIFETIME_SECONDS = 300;
const CLOCK_SKEW_SECONDS = 30;
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS }); }
function decodeBase64Url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("TOKEN_ENCODING_INVALID");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}
function decodeJsonPart(value) { return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))); }
function constantTimeStringEqual(left, right) {
  const a = new TextEncoder().encode(String(left)); const b = new TextEncoder().encode(String(right));
  if (a.length !== b.length) return false;
  let mismatch = 0; for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  return mismatch === 0;
}
export async function verifyIdentityToken(token, env, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof token !== "string" || token.length < 20 || token.length > MAX_TOKEN_LENGTH) return null;
  const secret = String(env.TRADING_IDENTITY_HMAC_SECRET || "");
  if (secret.length < 32) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodeJsonPart(encodedHeader); const claims = decodeJsonPart(encodedPayload);
    if (!header || header.alg !== "HS256" || header.typ !== "JWT") return null;
    if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
    if (typeof claims.jti !== "string" || !/^[A-Za-z0-9-]{16,80}$/.test(claims.jti)) return null;
    if (!constantTimeStringEqual(claims.iss, env.TRADING_TOKEN_ISSUER || "myearning-ai")) return null;
    if (!constantTimeStringEqual(claims.aud, env.TRADING_TOKEN_AUDIENCE || "xau-trading")) return null;
    if (typeof claims.sub !== "string" || claims.sub.length < 1 || claims.sub.length > 128) return null;
    if (typeof claims.iat !== "number" || typeof claims.exp !== "number") return null;
    const issuedAt = claims.iat; const expiresAt = claims.exp;
    if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)) return null;
    if (issuedAt > nowSeconds + CLOCK_SKEW_SECONDS) return null;
    if (expiresAt <= nowSeconds || expiresAt <= issuedAt) return null;
    if (expiresAt - issuedAt > MAX_TOKEN_LIFETIME_SECONDS) return null;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signature = decodeBase64Url(encodedSignature);
    const input = new TextEncoder().encode(encodedHeader + "." + encodedPayload);
    if (!await crypto.subtle.verify("HMAC", key, signature, input)) return null;
    return Object.freeze({ userId: claims.sub, jti: claims.jti, expiresAt: expiresAt });
  } catch { return null; }
}
async function bearerValue(request) {
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9._-]{20,512})$/.exec(authorization);
  return match ? match[1] : null;
}
function hexToBytes(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) throw new Error("KEY_INVALID");
  return Uint8Array.from(value.match(/.{2}/g), byte => parseInt(byte, 16));
}
function bytesToHex(value) { return Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, "0")).join(""); }
async function encryptDeviceSecret(secretHex, env) {
  const key = await crypto.subtle.importKey("raw", hexToBytes(String(env.TRADING_DEVICE_ENCRYPTION_KEY || "")), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, hexToBytes(secretHex));
  return { iv: bytesToHex(iv), ciphertext: bytesToHex(ciphertext) };
}
async function decryptDeviceSecret(ciphertextHex, ivHex, env) {
  const key = await crypto.subtle.importKey("raw", hexToBytes(String(env.TRADING_DEVICE_ENCRYPTION_KEY || "")), "AES-GCM", false, ["decrypt"]);
  const iv = Uint8Array.from(ivHex.match(/.{2}/g), x => parseInt(x, 16));
  const ciphertext = Uint8Array.from(ciphertextHex.match(/.{2}/g), x => parseInt(x, 16));
  return bytesToHex(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext));
}
async function hmacSha256Hex(secretHex, message) {
  const key = await crypto.subtle.importKey("raw", hexToBytes(secretHex), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
function randomSessionToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
async function exchangeIdentityToken(request, env) {
  if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
  const bearer = await bearerValue(request);
  const identity = bearer ? await verifyIdentityToken(bearer, env) : null;
  if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const sessionToken = randomSessionToken();
  const tokenHash = await sha256Hex(sessionToken);
  try {
    // Only a verified Agent identity can consume this per-owner exchange budget.
    // Ten exchanges per ten-minute window allow normal multi-device sign-in
    // while limiting repeated session creation for a single owner.
    let exchangeAllowed;
    try {
      exchangeAllowed = await consumeRateLimit(env, "identity-session-exchange", identity.userId, 10, 600);
    } catch {
      return json({ error: "SESSION_EXCHANGE_RATE_LIMIT_UNAVAILABLE" }, 503);
    }
    if (!exchangeAllowed) return json({ error: "SESSION_EXCHANGE_RATE_LIMITED" }, 429);
    // Expired replay markers and opaque sessions are no longer needed.
    // Cleanup is best-effort so a maintenance hiccup never blocks sign-in.
    await env.TRADING_DB.prepare(
      "DELETE FROM trading_consumed_identity_tokens WHERE expires_at <= ?"
    ).bind(nowIso).run().catch(() => undefined);
    await env.TRADING_DB.prepare(
      "DELETE FROM trading_sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL"
    ).bind(nowIso).run().catch(() => undefined);
    // D1 batch is transactional: the unique jti insert and session creation
    // either both commit or neither commits. Replayed identity assertions fail.
    const results = await env.TRADING_DB.batch([
      env.TRADING_DB.prepare("INSERT INTO trading_consumed_identity_tokens (jti, owner_user_id, consumed_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(identity.jti, identity.userId, nowIso, new Date(identity.expiresAt * 1000).toISOString()),
      env.TRADING_DB.prepare("INSERT INTO trading_sessions (token_hash, owner_user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, NULL)")
        .bind(tokenHash, identity.userId, nowIso, expiresAt)
    ]);
    if (!results || results.length !== 2 || results.some(result => result.success === false)) {
      return json({ error: "SESSION_EXCHANGE_FAILED" }, 503);
    }
    return json({ accessToken: sessionToken, tokenType: "Bearer", expiresAt });
  } catch {
    return json({ error: "IDENTITY_TOKEN_ALREADY_USED_OR_INVALID" }, 401);
  }
}
async function requestIdentity(request, env) {
  const bearer = await bearerValue(request);
  if (!bearer || !env.TRADING_DB) return null;
  const tokenHash = await sha256Hex(bearer);
  try {
    const session = await env.TRADING_DB.prepare(
      "SELECT owner_user_id FROM trading_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1"
    ).bind(tokenHash, new Date().toISOString()).first();
    return session?.owner_user_id ? Object.freeze({ userId: session.owner_user_id }) : null;
  } catch { return null; }
}

function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function consumeRateLimit(env, action, subject, maxAttempts, windowSeconds) {
  const rateKey = await sha256Hex(action + "\n" + subject);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(nowSeconds / windowSeconds) * windowSeconds;
  // Keep the hashed-key table bounded: retain at most one day of inactive buckets.
  await env.TRADING_DB.prepare(
    "DELETE FROM trading_rate_limits WHERE window_started_at < ?"
  ).bind(nowSeconds - 86400).run();
  const row = await env.TRADING_DB.prepare(
    "INSERT INTO trading_rate_limits (rate_key, window_started_at, attempts) VALUES (?, ?, 1) " +
    "ON CONFLICT(rate_key) DO UPDATE SET " +
    "attempts = CASE WHEN trading_rate_limits.window_started_at < excluded.window_started_at THEN 1 ELSE trading_rate_limits.attempts + 1 END, " +
    "window_started_at = CASE WHEN trading_rate_limits.window_started_at < excluded.window_started_at THEN excluded.window_started_at ELSE trading_rate_limits.window_started_at END " +
    "RETURNING attempts"
  ).bind(rateKey, windowStart).first();
  return Number.isInteger(row?.attempts) && row.attempts <= maxAttempts;
}
export async function readBoundedRequestText(request, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("REQUEST_LIMIT_INVALID");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
async function readJson(request, maxBytes = 8192) {
  try {
    const raw = await readBoundedRequestText(request, maxBytes);
    if (raw === null) return null;
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
function boundedText(value, pattern, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max && pattern.test(value);
}
async function createDevicePairing(request, env, accountId, identity) {
  const body = await readJson(request, 2048);
  if (!body) return json({ error: "INVALID_JSON" }, 400);
  const label = typeof body.label === "string" ? body.label.trim() : "MT5 terminal";
  if (!label || label.length > 48) return json({ error: "DEVICE_LABEL_INVALID" }, 400);
  const account = await env.TRADING_DB.prepare(
    "SELECT id FROM trading_accounts WHERE id = ? AND owner_user_id = ? LIMIT 1"
  ).bind(accountId, identity.userId).first();
  if (!account) return json({ error: "ACCOUNT_NOT_FOUND" }, 404);
  let pairingAllowed;
  try {
    pairingAllowed = await consumeRateLimit(env, "pairing-code-create", identity.userId + ":" + accountId, 5, 3600);
  } catch {
    return json({ error: "PAIRING_RATE_LIMIT_UNAVAILABLE" }, 503);
  }
  if (!pairingAllowed) return json({ error: "PAIRING_RATE_LIMITED" }, 429);
  const code = randomHex(16);
  const codeHash = await sha256Hex(code);
  const id = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
  try {
    await env.TRADING_DB.prepare(
      "INSERT INTO trading_ea_devices (id, account_id, device_label, pairing_code_hash, pairing_expires_at, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)"
    ).bind(id, accountId, label, codeHash, expiresAt, now.toISOString()).run();
    return json({ pairingCode: code, deviceId: id, expiresAt }, 201);
  } catch { return json({ error: "PAIRING_CREATE_FAILED" }, 503); }
}
async function claimDevicePairing(request, env) {
  if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
  const body = await readJson(request, 2048);
  if (!body || !boundedText(body.pairingCode, /^[a-f0-9]{32}$/, 32) ||
      !boundedText(body.fingerprint, /^[A-Fa-f0-9]{64}$/, 64)) return json({ error: "PAIRING_DATA_INVALID" }, 400);
  // Validate encryption configuration before consuming a rate-limit slot or
  // attempting WebCrypto. A missing/malformed key must fail with a safe 503.
  if (!/^[a-f0-9]{64}$/i.test(String(env.TRADING_DEVICE_ENCRYPTION_KEY || ""))) {
    return json({ error: "DEVICE_ENCRYPTION_NOT_CONFIGURED" }, 503);
  }
  // Cloudflare supplies the visitor IP in this header. Do not fall back to a
  // shared bucket: that would let one client throttle every pairing attempt.
  const clientIp = (request.headers.get("CF-Connecting-IP") || "").trim();
  if (!clientIp || clientIp.length > 64 || /[\s,]/.test(clientIp)) {
    return json({ error: "CLIENT_IP_UNAVAILABLE" }, 503);
  }
  let claimAllowed;
  try {
    claimAllowed = await consumeRateLimit(env, "device-pair-claim", clientIp, 20, 600);
  } catch {
    return json({ error: "PAIRING_RATE_LIMIT_UNAVAILABLE" }, 503);
  }
  if (!claimAllowed) return json({ error: "PAIRING_RATE_LIMITED" }, 429);
  const codeHash = await sha256Hex(body.pairingCode);
  const fingerprintHash = await sha256Hex(body.fingerprint.toLowerCase());
  const now = new Date().toISOString();
  const deviceToken = randomHex(32);
  const signingSecret = randomHex(32);
  let encryptedSecret;
  try { encryptedSecret = await encryptDeviceSecret(signingSecret, env); }
  catch { return json({ error: "DEVICE_ENCRYPTION_FAILED" }, 503); }
  const tokenHash = await sha256Hex(deviceToken);
  try {
    const device = await env.TRADING_DB.prepare(
      "SELECT id, account_id FROM trading_ea_devices WHERE pairing_code_hash = ? AND status = 'pending' AND pairing_expires_at > ? LIMIT 1"
    ).bind(codeHash, now).first();
    if (!device) return json({ error: "PAIRING_CODE_INVALID_OR_EXPIRED" }, 401);
    const result = await env.TRADING_DB.prepare(
      "UPDATE trading_ea_devices SET pairing_code_hash = NULL, pairing_expires_at = NULL, device_fingerprint_hash = ?, token_hash = ?, signing_secret_ciphertext = ?, signing_secret_iv = ?, status = 'active' WHERE id = ? AND pairing_code_hash = ? AND status = 'pending' AND pairing_expires_at > ?"
    ).bind(fingerprintHash, tokenHash, encryptedSecret.ciphertext, encryptedSecret.iv, device.id, codeHash, now).run();
    if (result?.meta?.changes !== 1) return json({ error: "PAIRING_CODE_ALREADY_USED" }, 409);
    return json({ deviceId: device.id, deviceToken, signingSecret, tokenType: "Bearer" }, 201);
  } catch { return json({ error: "DEVICE_PAIRING_FAILED" }, 503); }
}
async function deviceHeartbeat(request, env) {
  if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
  const bearer = await bearerValue(request);
  if (!bearer) return json({ error: "UNAUTHORIZED" }, 401);
  const tokenHash = await sha256Hex(bearer);
  const timestampHeader = request.headers.get("x-device-timestamp") || "";
  const signature = request.headers.get("x-device-signature") || "";
  if (!/^\d{10}$/.test(timestampHeader) || !/^[a-f0-9]{64}$/.test(signature)) return json({ error: "DEVICE_SIGNATURE_REQUIRED" }, 401);
  const timestamp = Number(timestampHeader);
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 60) return json({ error: "DEVICE_TIMESTAMP_STALE" }, 401);
  let raw;
  try { raw = await readBoundedRequestText(request, 4096); }
  catch { return json({ error: "INVALID_JSON" }, 400); }
  if (raw === null) return json({ error: "REQUEST_TOO_LARGE" }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: "INVALID_JSON" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body) || !Number.isSafeInteger(body.sequence) || body.sequence < 1 ||
      body.accountMode !== "demo" ||
      !boundedText(body.symbol, /^XAUUSD[A-Za-z0-9._-]*$/i, 32) ||
      !boundedText(body.currency, /^[A-Za-z]{3,8}$/, 8)) return json({ error: "HEARTBEAT_DATA_INVALID" }, 400);
  const amounts = ["balance", "equity", "margin", "freeMargin"];
  if (amounts.some(key => typeof body[key] !== "number" || !Number.isFinite(body[key]) || Math.abs(body[key]) > 1e12) || body.balance < 0 || body.equity <= 0 || body.margin < 0) return json({ error: "ACCOUNT_SNAPSHOT_INVALID" }, 400);
  // Margin may legitimately exceed equity during severe drawdown; preserve the broker snapshot.
  const canonical = "POST\n/v1/device/heartbeat\n" + timestampHeader + "\n" + body.sequence + "\n" + await sha256Hex(raw);
  const now = new Date().toISOString();
  try {
    const device = await env.TRADING_DB.prepare(
      "SELECT d.id, d.account_id, d.signing_secret_ciphertext, d.signing_secret_iv, a.owner_user_id FROM trading_ea_devices d JOIN trading_accounts a ON a.id = d.account_id WHERE d.token_hash = ? AND d.status = 'active' LIMIT 1"
    ).bind(tokenHash).first();
    if (!device?.signing_secret_ciphertext || !device?.signing_secret_iv) return json({ error: "DEVICE_UNAUTHORIZED" }, 401);
    const signingSecret = await decryptDeviceSecret(device.signing_secret_ciphertext, device.signing_secret_iv, env);
    const expected = await hmacSha256Hex(signingSecret, canonical);
    if (!constantTimeStringEqual(expected, signature)) return json({ error: "DEVICE_SIGNATURE_INVALID" }, 401);
    // D1 batch is transactional. changes() gates the snapshot on the conditional
    // sequence update, and gates the account update on the snapshot insert.
    const results = await env.TRADING_DB.batch([
      env.TRADING_DB.prepare(
        "UPDATE trading_ea_devices SET last_sequence = ?, last_heartbeat_at = ? WHERE id = ? AND token_hash = ? AND status = 'active' AND last_sequence < ? AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)"
      ).bind(body.sequence, now, device.id, tokenHash, body.sequence, new Date(Date.now() - 30000).toISOString()),
      env.TRADING_DB.prepare(
        "INSERT INTO trading_account_snapshots (id, account_id, balance, equity, margin, free_margin, currency, observed_at) " +
        "SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1 " +
        "ON CONFLICT(account_id) DO UPDATE SET balance = excluded.balance, equity = excluded.equity, " +
        "margin = excluded.margin, free_margin = excluded.free_margin, currency = excluded.currency, observed_at = excluded.observed_at"
      ).bind(crypto.randomUUID(), device.account_id, body.balance, body.equity, body.margin, body.freeMargin, body.currency.toUpperCase(), now),
      env.TRADING_DB.prepare(
        "UPDATE trading_accounts SET trading_symbol = ?, status = CASE WHEN ? = 'demo' AND status = 'pending' THEN 'demo_connected' WHEN ? = 'real' AND status = 'pending' THEN 'real_locked' ELSE status END, updated_at = ? WHERE id = ? AND owner_user_id = ? AND changes() = 1"
      ).bind(body.symbol, body.accountMode, body.accountMode, now, device.account_id, device.owner_user_id),
      env.TRADING_DB.prepare(
        "INSERT INTO trading_daily_risk_state (account_id, trading_day_utc, starting_equity, current_equity, max_daily_loss_percent, observed_at) " +
        "SELECT account_id, date('now'), equity, equity, 0, ? FROM trading_account_snapshots " +
        "WHERE account_id = ? AND observed_at = ? AND equity > 0 AND changes() = 1 " +
        "ON CONFLICT(account_id, trading_day_utc) DO UPDATE SET current_equity = excluded.current_equity, " +
        "max_daily_loss_percent = MAX(trading_daily_risk_state.max_daily_loss_percent, " +
        "MAX(0, (trading_daily_risk_state.starting_equity - excluded.current_equity) * 100.0 / trading_daily_risk_state.starting_equity)), " +
        "observed_at = excluded.observed_at"
      ).bind(now, device.account_id, now),
      env.TRADING_DB.prepare(
        "DELETE FROM trading_daily_risk_state WHERE account_id = ? AND trading_day_utc < date('now', '-90 days') AND changes() = 1"
      ).bind(device.account_id)
    ]);
    if (!results || results.length !== 5 || results.some(result => result?.success === false)) {
      return json({ error: "HEARTBEAT_PROCESSING_FAILED" }, 503);
    }
    if (results[0]?.meta?.changes !== 1) return json({ error: "HEARTBEAT_REPLAY_OR_TOO_FREQUENT" }, 409);
    if (results[1]?.meta?.changes !== 1 || results[2]?.meta?.changes !== 1) {
      return json({ error: "HEARTBEAT_PROCESSING_FAILED" }, 503);
    }
    return json({ accepted: true, deviceId: device.id, observedAt: now, tradingExecutionEnabled: false });
  } catch { return json({ error: "HEARTBEAT_PROCESSING_FAILED" }, 503); }
}
async function deviceHeartbeatV2(request, env) {
  if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
  const bearer = await bearerValue(request);
  if (!bearer) return json({ error: "UNAUTHORIZED" }, 401);
  const tokenHash = await sha256Hex(bearer);
  const timestampHeader = request.headers.get("x-device-timestamp") || "";
  const signature = request.headers.get("x-device-signature") || "";
  if (!/^\d{10}$/.test(timestampHeader) || !/^[a-f0-9]{64}$/.test(signature)) {
    return json({ error: "DEVICE_SIGNATURE_REQUIRED" }, 401);
  }
  const timestamp = Number(timestampHeader);
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 60) {
    return json({ error: "DEVICE_TIMESTAMP_STALE" }, 401);
  }
  let raw;
  try { raw = await readBoundedRequestText(request, 32768); }
  catch { return json({ error: "INVALID_JSON" }, 400); }
  if (raw === null) return json({ error: "REQUEST_TOO_LARGE" }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: "INVALID_JSON" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !Number.isSafeInteger(body.sequence) || body.sequence < 1 ||
      !boundedText(body.currency, /^[A-Za-z]{3,8}$/, 8)) {
    return json({ error: "HEARTBEAT_DATA_INVALID" }, 400);
  }
  const amounts = ["balance", "equity", "margin", "freeMargin"];
  if (amounts.some(key => typeof body[key] !== "number" || !Number.isFinite(body[key]) || Math.abs(body[key]) > 1e12) ||
      body.balance < 0 || body.equity <= 0 || body.margin < 0) {
    return json({ error: "ACCOUNT_SNAPSHOT_INVALID" }, 400);
  }

  const canonical = "POST\n/v2/device/heartbeat\n" + timestampHeader + "\n" +
    body.sequence + "\n" + await sha256Hex(raw);
  const now = new Date().toISOString();
  try {
    const device = await env.TRADING_DB.prepare(
      "SELECT d.id, d.account_id, d.signing_secret_ciphertext, d.signing_secret_iv, a.owner_user_id " +
      "FROM trading_ea_devices d JOIN trading_accounts a ON a.id = d.account_id " +
      "WHERE d.token_hash = ? AND d.status = 'active' LIMIT 1"
    ).bind(tokenHash).first();
    if (!device?.signing_secret_ciphertext || !device?.signing_secret_iv) {
      return json({ error: "DEVICE_UNAUTHORIZED" }, 401);
    }
    const signingSecret = await decryptDeviceSecret(device.signing_secret_ciphertext, device.signing_secret_iv, env);
    const expected = await hmacSha256Hex(signingSecret, canonical);
    if (!constantTimeStringEqual(expected, signature)) return json({ error: "DEVICE_SIGNATURE_INVALID" }, 401);

    const telemetry = validateTelemetryV2(body);
    if (!telemetry.ok) return json({ error: telemetry.reason, decision: "NO_TRADE" }, 422);

    // Every write is in one D1 batch. Follow-up statements are scoped to the
    // device's accepted sequence and timestamp; a failed/replayed sequence
    // cannot replace account data or clear a previous position snapshot.
    const acceptedDevice = "EXISTS (SELECT 1 FROM trading_ea_devices WHERE id = ? AND account_id = ? " +
      "AND status = 'active' AND last_sequence = ? AND last_heartbeat_at = ?)";
    const statements = [
      env.TRADING_DB.prepare(
        "UPDATE trading_ea_devices SET last_sequence = ?, last_heartbeat_at = ? " +
        "WHERE id = ? AND token_hash = ? AND status = 'active' AND last_sequence < ? " +
        "AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)"
      ).bind(body.sequence, now, device.id, tokenHash, body.sequence, new Date(Date.now() - 30000).toISOString()),
      env.TRADING_DB.prepare(
        "INSERT INTO trading_account_snapshots (id, account_id, balance, equity, margin, free_margin, currency, observed_at) " +
        "SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE " + acceptedDevice +
        " ON CONFLICT(account_id) DO UPDATE SET balance = excluded.balance, equity = excluded.equity, " +
        "margin = excluded.margin, free_margin = excluded.free_margin, currency = excluded.currency, observed_at = excluded.observed_at"
      ).bind(crypto.randomUUID(), device.account_id, body.balance, body.equity, body.margin, body.freeMargin,
        body.currency.toUpperCase(), now, device.id, device.account_id, body.sequence, now),
      env.TRADING_DB.prepare(
        "INSERT INTO trading_symbol_metadata (account_id, symbol, digits, tick_size, tick_value_per_lot, volume_min, volume_step, volume_max, bid, ask, spread_ticks, observed_at) " +
        "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE " + acceptedDevice +
        " ON CONFLICT(account_id) DO UPDATE SET symbol = excluded.symbol, digits = excluded.digits, " +
        "tick_size = excluded.tick_size, tick_value_per_lot = excluded.tick_value_per_lot, " +
        "volume_min = excluded.volume_min, volume_step = excluded.volume_step, volume_max = excluded.volume_max, " +
        "bid = excluded.bid, ask = excluded.ask, spread_ticks = excluded.spread_ticks, observed_at = excluded.observed_at"
      ).bind(device.account_id, telemetry.symbolMetadata.symbol, telemetry.symbolMetadata.digits,
        telemetry.symbolMetadata.tickSize, telemetry.symbolMetadata.tickValuePerLot,
        telemetry.symbolMetadata.volumeMin, telemetry.symbolMetadata.volumeStep,
        telemetry.symbolMetadata.volumeMax, telemetry.symbolMetadata.bid, telemetry.symbolMetadata.ask,
        telemetry.symbolMetadata.spreadTicks, now, device.id, device.account_id, body.sequence, now),
      env.TRADING_DB.prepare(
        "DELETE FROM trading_open_positions WHERE account_id = ? AND " + acceptedDevice
      ).bind(device.account_id, device.id, device.account_id, body.sequence, now),
      env.TRADING_DB.prepare(
        "UPDATE trading_accounts SET trading_symbol = ?, " +
        "status = CASE WHEN status = 'pending' THEN 'demo_connected' ELSE status END, updated_at = ? " +
        "WHERE id = ? AND owner_user_id = ? AND " + acceptedDevice
      ).bind(telemetry.symbolMetadata.symbol, now, device.account_id, device.owner_user_id,
        device.id, device.account_id, body.sequence, now)
    ];
    for (const position of telemetry.positions) {
      statements.push(env.TRADING_DB.prepare(
        "INSERT INTO trading_open_positions (id, account_id, broker_position_id, symbol, side, volume, open_price, stop_loss, opened_at, current_price, observed_at) " +
        "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE " + acceptedDevice
      ).bind(crypto.randomUUID(), device.account_id, position.positionId, position.symbol,
        position.side, position.volume, position.openPrice, position.stopLoss, position.openedAt, position.currentPrice, now,
        device.id, device.account_id, body.sequence, now));
    }
    // Keep the observed (unverified) daily-drawdown row in the same D1
    // transaction as the accepted heartbeat and complete exposure snapshot.
    // The accepted-device predicate prevents a rejected/replayed sequence from
    // advancing the daily state independently of the telemetry it represents.
    statements.push(env.TRADING_DB.prepare(
      "INSERT INTO trading_daily_risk_state (account_id, trading_day_utc, starting_equity, current_equity, max_daily_loss_percent, observed_at) " +
      "SELECT ?, date('now'), ?, ?, 0, ? WHERE ? > 0 AND " + acceptedDevice +
      " ON CONFLICT(account_id, trading_day_utc) DO UPDATE SET current_equity = excluded.current_equity, " +
      "max_daily_loss_percent = MAX(trading_daily_risk_state.max_daily_loss_percent, " +
      "MAX(0, (trading_daily_risk_state.starting_equity - excluded.current_equity) * 100.0 / trading_daily_risk_state.starting_equity)), " +
      "observed_at = excluded.observed_at"
    ).bind(device.account_id, body.equity, body.equity, now, body.equity,
      device.id, device.account_id, body.sequence, now));

    const results = await env.TRADING_DB.batch(statements);
    if (!results || results.length !== statements.length || results.some(result => result?.success === false)) {
      return json({ error: "HEARTBEAT_PROCESSING_FAILED" }, 503);
    }
    if (results[0]?.meta?.changes !== 1) return json({ error: "HEARTBEAT_REPLAY_OR_TOO_FREQUENT" }, 409);
    if (results[1]?.meta?.changes !== 1 || results[2]?.meta?.changes !== 1 ||
        results[3]?.success === false || results[4]?.meta?.changes !== 1 ||
        results.slice(5).some(result => result?.meta?.changes !== 1)) {
      return json({ error: "HEARTBEAT_PROCESSING_FAILED" }, 503);
    }

    // This is still a first-heartbeat observation, never a verified UTC
    // opening-equity baseline and never a permission to trade.
    await env.TRADING_DB.prepare(
      "DELETE FROM trading_daily_risk_state WHERE account_id = ? AND trading_day_utc < date('now', '-90 days')"
    ).bind(device.account_id).run().catch(() => undefined);
    return json({
      accepted: true, telemetryVersion: 2, deviceId: device.id,
      positionsCount: telemetry.positions.length, positionsComplete: true,
      riskEvaluable: telemetry.riskEvaluable,
      symbol: telemetry.symbolMetadata.symbol, observedAt: now,
      tradingExecutionEnabled: false, recommendationOnly: true
    });
  } catch { return json({ error: "HEARTBEAT_PROCESSING_FAILED" }, 503); }
}
async function listAccountDevices(env, accountId, identity) {
  try {
    const result = await env.TRADING_DB.prepare(
      "SELECT d.id, d.device_label, d.status, d.created_at, d.last_heartbeat_at, d.last_sequence, a.id AS account_id FROM trading_ea_devices d JOIN trading_accounts a ON a.id = d.account_id WHERE a.id = ? AND a.owner_user_id = ? ORDER BY d.created_at DESC"
    ).bind(accountId, identity.userId).all();
    return json({ devices: result.results || [] });
  } catch { return json({ error: "DEVICE_LIST_FAILED" }, 503); }
}
async function revokeDevice(request, env, accountId, deviceId, identity) {
  const now = new Date().toISOString();
  try {
    const result = await env.TRADING_DB.prepare(
      "UPDATE trading_ea_devices SET status = 'revoked', token_hash = NULL, pairing_code_hash = NULL, pairing_expires_at = NULL, revoked_at = ? WHERE id = ? AND account_id IN (SELECT id FROM trading_accounts WHERE id = ? AND owner_user_id = ?) AND status IN ('pending','active')"
    ).bind(now, deviceId, accountId, identity.userId).run();
    if (result?.meta?.changes !== 1) return json({ error: "DEVICE_NOT_FOUND" }, 404);
    return json({ revoked: true, deviceId });
  } catch { return json({ error: "DEVICE_REVOKE_FAILED" }, 503); }
}
async function getAccountSnapshot(env, accountId, identity) {
  try {
    const snapshot = await env.TRADING_DB.prepare(
      "SELECT s.balance, s.equity, s.margin, s.free_margin, s.currency, s.observed_at FROM trading_account_snapshots s JOIN trading_accounts a ON a.id = s.account_id WHERE s.account_id = ? AND a.owner_user_id = ? ORDER BY s.observed_at DESC LIMIT 1"
    ).bind(accountId, identity.userId).first();
    const observedMs = snapshot ? Date.parse(snapshot.observed_at) : NaN;
    const nowMs = Date.now();
    const snapshotStale = !Number.isFinite(observedMs) || observedMs > nowMs + 60000 || nowMs - observedMs > 90000;
    return json({ snapshot: snapshot || null, snapshotStale, tradingExecutionEnabled: false });
  } catch { return json({ error: "ACCOUNT_SNAPSHOT_READ_FAILED" }, 503); }
}
async function getAccountTelemetry(env, accountId, identity) {
  try {
    const [positionsResult, symbolMetadata] = await Promise.all([
      env.TRADING_DB.prepare(
        "SELECT p.broker_position_id, p.symbol, p.side, p.volume, p.open_price, p.stop_loss, p.opened_at, p.current_price, p.observed_at " +
        "FROM trading_open_positions p JOIN trading_accounts a ON a.id = p.account_id " +
        "WHERE p.account_id = ? AND a.owner_user_id = ? ORDER BY p.opened_at DESC LIMIT 50"
      ).bind(accountId, identity.userId).all(),
      env.TRADING_DB.prepare(
        "SELECT m.symbol, m.digits, m.tick_size, m.tick_value_per_lot, m.volume_min, m.volume_step, m.volume_max, m.bid, m.ask, m.spread_ticks, m.observed_at " +
        "FROM trading_symbol_metadata m JOIN trading_accounts a ON a.id = m.account_id " +
        "WHERE m.account_id = ? AND a.owner_user_id = ? ORDER BY m.observed_at DESC LIMIT 1"
      ).bind(accountId, identity.userId).first()
    ]);
    const nowMs = Date.now();
    const isFresh = value => {
      const observedMs = value ? Date.parse(value) : NaN;
      return Number.isFinite(observedMs) && observedMs <= nowMs + 60000 && nowMs - observedMs <= 90000;
    };
    const positions = positionsResult.results || [];
    return json({
      positions,
      positionsStale: positions.length === 0 ? !isFresh(symbolMetadata?.observed_at) : positions.some(position => !isFresh(position.observed_at)),
      symbolMetadata: symbolMetadata || null,
      symbolMetadataStale: !symbolMetadata || !isFresh(symbolMetadata.observed_at),
      tradingExecutionEnabled: false
    });
  } catch { return json({ error: "ACCOUNT_TELEMETRY_READ_FAILED" }, 503); }
}
async function getDailyRisk(env, accountId, identity) {
  try {
    const row = await env.TRADING_DB.prepare(
      "SELECT p.daily_loss_limit_percent, d.trading_day_utc, d.starting_equity, d.current_equity, d.max_daily_loss_percent, d.observed_at " +
      "FROM trading_accounts a JOIN trading_risk_profiles p ON p.account_id = a.id " +
      "LEFT JOIN trading_daily_risk_state d ON d.account_id = a.id AND d.trading_day_utc = date('now') " +
      "WHERE a.id = ? AND a.owner_user_id = ? LIMIT 1"
    ).bind(accountId, identity.userId).first();
    if (!row) return json({ error: "ACCOUNT_NOT_FOUND" }, 404);
    const observedMs = row.observed_at ? Date.parse(row.observed_at) : NaN;
    const stateFresh = Number.isFinite(observedMs) && observedMs <= Date.now() + 60000 && Date.now() - observedMs <= 90000;
    const baselineAvailable = typeof row.max_daily_loss_percent === "number";
    const observedDrawdown = baselineAvailable && stateFresh
      ? evaluateDailyLossLimit({
          dailyLossPercent: row.max_daily_loss_percent,
          dailyLossLimitPercent: row.daily_loss_limit_percent
        })
      : { decision: "NO_TRADE", reason: baselineAvailable ? "DAILY_RISK_DATA_STALE" : "DAILY_RISK_BASELINE_UNAVAILABLE" };
    // The current baseline is created by the first heartbeat received during a UTC
    // day, not by a broker-certified day-opening equity snapshot. Show the measured
    // drawdown for information, but never treat this baseline as a valid daily-loss
    // gate: losses before the first heartbeat could be missing.
    const gate = !baselineAvailable
      ? { decision: "NO_TRADE", reason: "DAILY_RISK_BASELINE_UNAVAILABLE" }
      : !stateFresh
        ? { decision: "NO_TRADE", reason: "DAILY_RISK_DATA_STALE" }
        : { decision: "NO_TRADE", reason: "DAILY_RISK_BASELINE_UNVERIFIED" };
    return json({
      dailyRisk: {
        tradingDayUtc: row.trading_day_utc || null,
        startingEquity: row.starting_equity ?? null,
        currentEquity: row.current_equity ?? null,
        maxDailyLossPercent: row.max_daily_loss_percent ?? null,
        dailyLossLimitPercent: row.daily_loss_limit_percent,
        baselineStatus: baselineAvailable ? "first_heartbeat_unverified" : "unavailable",
        observedDrawdownDecision: observedDrawdown.decision,
        observedDrawdownReason: observedDrawdown.reason,
        observedAt: row.observed_at || null,
        decision: gate.decision,
        reason: gate.reason,
        tradingExecutionEnabled: false
      }
    });
  } catch { return json({ error: "DAILY_RISK_READ_FAILED" }, 503); }
}
async function getRiskProfile(env, accountId, identity) {
  try {
    const profile = await env.TRADING_DB.prepare(
      "SELECT p.risk_percent, p.daily_loss_limit_percent, p.max_open_positions, p.enabled, p.updated_at, COALESCE(p.profile_version, 1) AS profile_version, p.confirmed_version, p.confirmed_at FROM trading_risk_profiles p JOIN trading_accounts a ON a.id = p.account_id WHERE p.account_id = ? AND a.owner_user_id = ? LIMIT 1"
    ).bind(accountId, identity.userId).first();
    if (!profile) return json({ error: "ACCOUNT_NOT_FOUND" }, 404);
    const confirmed = profile.confirmed_version != null && profile.confirmed_version === profile.profile_version && !!profile.confirmed_at;
    return json({
      riskProfile: { riskPercent: profile.risk_percent, dailyLossLimitPercent: profile.daily_loss_limit_percent,
        maxOpenPositions: profile.max_open_positions, enabled: false, updatedAt: profile.updated_at,
        profileVersion: profile.profile_version, confirmed, confirmedAt: confirmed ? profile.confirmed_at : null },
      tradingExecutionEnabled: false
    });
  } catch { return json({ error: "RISK_PROFILE_READ_FAILED" }, 503); }
}
async function updateRiskProfile(request, env, accountId, identity) {
  const body = await readJson(request, 2048);
  if (!body) return json({ error: "INVALID_JSON" }, 400);
  const { riskPercent, dailyLossLimitPercent, maxOpenPositions } = body;
  if (typeof riskPercent !== "number" || !Number.isFinite(riskPercent) || riskPercent < 0.01 || riskPercent > 100 ||
      typeof dailyLossLimitPercent !== "number" || !Number.isFinite(dailyLossLimitPercent) || dailyLossLimitPercent < 0.01 || dailyLossLimitPercent > 100 ||
      !Number.isSafeInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > 3) {
    return json({ error: "RISK_PROFILE_INVALID", limits: { riskPercent: "0.01-100", dailyLossLimitPercent: "0.01-100", maxOpenPositions: "1-3" } }, 400);
  }
  const now = new Date().toISOString();
  try {
    const results = await env.TRADING_DB.batch([
      env.TRADING_DB.prepare(
        "UPDATE trading_risk_profiles SET risk_percent = ?, daily_loss_limit_percent = ?, max_open_positions = ?, enabled = 0, profile_version = COALESCE(profile_version, 1) + 1, confirmed_version = NULL, confirmed_at = NULL, confirmed_by_owner_user_id = NULL, updated_at = ? WHERE account_id = ? AND account_id IN (SELECT id FROM trading_accounts WHERE id = ? AND owner_user_id = ?)"
      ).bind(riskPercent, dailyLossLimitPercent, maxOpenPositions, now, accountId, accountId, identity.userId),
      env.TRADING_DB.prepare(
        "INSERT INTO trading_audit_log (id, owner_user_id, account_id, event_type, details_json, created_at) SELECT ?, ?, ?, 'risk_profile_saved_unconfirmed', json_object('profileVersion', profile_version), ? FROM trading_risk_profiles WHERE account_id = ? AND account_id IN (SELECT id FROM trading_accounts WHERE id = ? AND owner_user_id = ?)"
      ).bind(crypto.randomUUID(), identity.userId, accountId, now, accountId, accountId, identity.userId)
    ]);
    if (results?.[0]?.meta?.changes !== 1) return json({ error: "ACCOUNT_NOT_FOUND" }, 404);
    return getRiskProfile(env, accountId, identity);
  } catch { return json({ error: "RISK_PROFILE_UPDATE_FAILED" }, 503); }
}
async function confirmRiskProfile(request, env, accountId, identity) {
  const body = await readJson(request, 1024);
  if (!body) return json({ error: "INVALID_JSON" }, 400);
  if (!Number.isSafeInteger(body.profileVersion) ||
      Object.keys(body).some(key => key !== "profileVersion")) {
    return json({ error: "RISK_PROFILE_CONFIRMATION_INVALID" }, 400);
  }
  // Schema version 1 contains unapproved placeholders only. An owner must save
  // their own risk choices first, which advances the profile version to 2+.
  if (body.profileVersion < 2) {
    return json({ error: "RISK_PROFILE_OWNER_CHOICE_REQUIRED" }, 409);
  }
  const now = new Date().toISOString();
  try {
    const results = await env.TRADING_DB.batch([
      env.TRADING_DB.prepare(
        "UPDATE trading_risk_profiles SET confirmed_version = profile_version, confirmed_at = ?, confirmed_by_owner_user_id = ?, enabled = 0 WHERE account_id = ? AND profile_version = ? AND account_id IN (SELECT id FROM trading_accounts WHERE id = ? AND owner_user_id = ?)"
      ).bind(now, identity.userId, accountId, body.profileVersion, accountId, identity.userId),
      env.TRADING_DB.prepare(
        "INSERT INTO trading_audit_log (id, owner_user_id, account_id, event_type, details_json, created_at) SELECT ?, ?, ?, 'risk_profile_owner_confirmed', json_object('profileVersion', confirmed_version), ? FROM trading_risk_profiles WHERE account_id = ? AND profile_version = ? AND confirmed_version = profile_version AND confirmed_at = ? AND confirmed_by_owner_user_id = ? AND account_id IN (SELECT id FROM trading_accounts WHERE id = ? AND owner_user_id = ?)"
      ).bind(crypto.randomUUID(), identity.userId, accountId, now, accountId, body.profileVersion, now, identity.userId, accountId, identity.userId)
    ]);
    if (results?.[0]?.meta?.changes !== 1) {
      const owned = await env.TRADING_DB.prepare("SELECT 1 AS ok FROM trading_accounts WHERE id = ? AND owner_user_id = ?").bind(accountId, identity.userId).first();
      return owned ? json({ error: "RISK_PROFILE_VERSION_CONFLICT" }, 409) : json({ error: "ACCOUNT_NOT_FOUND" }, 404);
    }
    return getRiskProfile(env, accountId, identity);
  } catch { return json({ error: "RISK_PROFILE_CONFIRMATION_FAILED" }, 503); }
}
function validRequestKey(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{16,100}$/.test(value); }
export async function handleTradingRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return json({ ok: true, service: "myearning-trading-worker", tradingExecutionEnabled: false });
  }
  if (url.pathname === "/v1/session/exchange" && request.method === "POST") return exchangeIdentityToken(request, env);

  // Revoke only the opaque Trading bearer presented by this caller. The token
  // hash is the sole selector; no owner ID or other account can be supplied.
  if (url.pathname === "/v1/session/revoke" && request.method === "POST") {
    const bearer = await bearerValue(request);
    if (!bearer || !env.TRADING_DB) return json({ error: "UNAUTHORIZED" }, 401);
    const tokenHash = await sha256Hex(bearer);
    try {
      const result = await env.TRADING_DB.prepare(
        "UPDATE trading_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?"
      ).bind(new Date().toISOString(), tokenHash, new Date().toISOString()).run();
      if (result?.meta?.changes === 1) {
        return json({ ok: true, revoked: true, alreadyInactive: false, tradingExecutionEnabled: false });
      }
      // Idempotent retry: a lost response or concurrent logout must not turn an
      // already-revoked/expired bearer into a misleading client-side failure.
      return json({ ok: true, revoked: false, alreadyInactive: true, tradingExecutionEnabled: false });
    } catch {
      return json({ error: "SESSION_REVOCATION_FAILED" }, 503);
    }
  }

  if (url.pathname === "/v1/device/pair" && request.method === "POST") return claimDevicePairing(request, env);
  if (url.pathname === "/v1/device/heartbeat" && request.method === "POST") return deviceHeartbeat(request, env);
  if (url.pathname === "/v2/device/heartbeat" && request.method === "POST") return deviceHeartbeatV2(request, env);
  const snapshotMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/snapshot$/.exec(url.pathname);
  if (snapshotMatch && request.method === "GET") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return getAccountSnapshot(env, snapshotMatch[1], identity);
  }
  const telemetryMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/telemetry$/.exec(url.pathname);
  if (telemetryMatch && request.method === "GET") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return getAccountTelemetry(env, telemetryMatch[1], identity);
  }
  const dailyRiskMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/daily-risk$/.exec(url.pathname);
  if (dailyRiskMatch && request.method === "GET") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return getDailyRisk(env, dailyRiskMatch[1], identity);
  }
  const riskConfirmMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/risk-profile\/confirm$/.exec(url.pathname);
  if (riskConfirmMatch && request.method === "POST") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return confirmRiskProfile(request, env, riskConfirmMatch[1], identity);
  }
  const riskProfileMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/risk-profile$/.exec(url.pathname);
  if (riskProfileMatch && (request.method === "GET" || request.method === "PUT")) {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return request.method === "GET"
      ? getRiskProfile(env, riskProfileMatch[1], identity)
      : updateRiskProfile(request, env, riskProfileMatch[1], identity);
  }
  const revokeMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/devices\/([A-Za-z0-9-]{1,64})\/revoke$/.exec(url.pathname);
  if (revokeMatch && request.method === "POST") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return revokeDevice(request, env, revokeMatch[1], revokeMatch[2], identity);
  }
  const devicesMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/devices$/.exec(url.pathname);
  if (devicesMatch && request.method === "GET") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return listAccountDevices(env, devicesMatch[1], identity);
  }
  const pairingMatch = /^\/v1\/accounts\/([A-Za-z0-9-]{1,64})\/device-pairings$/.exec(url.pathname);
  if (pairingMatch && request.method === "POST") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    return createDevicePairing(request, env, pairingMatch[1], identity);
  }
  if (url.pathname === "/v1/me" && request.method === "GET") {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    return json({ userId: identity.userId, tradingExecutionEnabled: false });
  }
  if (url.pathname === "/v1/accounts" && (request.method === "GET" || request.method === "POST")) {
    const identity = await requestIdentity(request, env);
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    if (!env.TRADING_DB) return json({ error: "TRADING_DATABASE_UNAVAILABLE" }, 503);
    try {
      if (request.method === "GET") {
        const result = await env.TRADING_DB.prepare(
          "SELECT id, broker, account_type, display_label, trading_symbol, status, created_at, updated_at FROM trading_accounts WHERE owner_user_id = ? ORDER BY created_at ASC"
        ).bind(identity.userId).all();
        return json({ accounts: result.results || [] });
      }
      const requestKey = request.headers.get("idempotency-key") || "";
      if (!validRequestKey(requestKey)) return json({ error: "IDEMPOTENCY_KEY_REQUIRED" }, 400);
      const body = await readJson(request, 2048);
      if (!body) return json({ error: "INVALID_JSON" }, 400);
      const displayLabel = typeof body.displayLabel === "string" ? body.displayLabel.trim() : "My Exness Standard";
      if (!displayLabel || displayLabel.length > 64) return json({ error: "DISPLAY_LABEL_INVALID" }, 400);
      const existing = await env.TRADING_DB.prepare(
        "SELECT id, broker, account_type, display_label, trading_symbol, status, created_at, updated_at FROM trading_accounts WHERE owner_user_id = ? AND request_key = ? LIMIT 1"
      ).bind(identity.userId, requestKey).first();
      if (existing) return json({ account: existing, created: false });
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const created = await env.TRADING_DB.batch([
        env.TRADING_DB.prepare(
          "INSERT OR IGNORE INTO trading_accounts (id, owner_user_id, broker, account_type, display_label, trading_symbol, status, request_key, created_at, updated_at) VALUES (?, ?, 'exness', 'standard', ?, NULL, 'pending', ?, ?, ?)"
        ).bind(id, identity.userId, displayLabel, requestKey, now, now),
        env.TRADING_DB.prepare(
          "INSERT OR IGNORE INTO trading_risk_profiles (account_id, updated_at) SELECT id, ? FROM trading_accounts WHERE owner_user_id = ? AND request_key = ?"
        ).bind(now, identity.userId, requestKey)
      ]);
      if (!created || created.length !== 2 || created.some(result => result?.success === false)) {
        return json({ error: "ACCOUNT_CREATE_FAILED" }, 503);
      }
      const account = await env.TRADING_DB.prepare(
        "SELECT id, broker, account_type, display_label, trading_symbol, status, created_at, updated_at FROM trading_accounts WHERE owner_user_id = ? AND request_key = ? LIMIT 1"
      ).bind(identity.userId, requestKey).first();
      if (!account) return json({ error: "ACCOUNT_CREATE_FAILED" }, 503);
      return json({ account, created: account.id === id }, account.id === id ? 201 : 200);
    } catch {
      return json({ error: "TRADING_DATABASE_ERROR" }, 503);
    }
  }
  return json({ error: "NOT_FOUND" }, 404);
}
export default { fetch(request, env) { return handleTradingRequest(request, env); } };
