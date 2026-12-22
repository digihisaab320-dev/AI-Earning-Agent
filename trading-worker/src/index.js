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
    const issuedAt = Number(claims.iat); const expiresAt = Number(claims.exp);
    if (!Number.isInteger(issuedAt) || !Number.isInteger(expiresAt)) return null;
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
function validRequestKey(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{16,100}$/.test(value); }
export async function handleTradingRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return json({ ok: true, service: "myearning-trading-worker", tradingExecutionEnabled: false });
  }
  if (url.pathname === "/v1/session/exchange" && request.method === "POST") return exchangeIdentityToken(request, env);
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
      let body;
      try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
      const displayLabel = typeof body?.displayLabel === "string" ? body.displayLabel.trim() : "My Exness Cent";
      if (!displayLabel || displayLabel.length > 64) return json({ error: "DISPLAY_LABEL_INVALID" }, 400);
      const existing = await env.TRADING_DB.prepare(
        "SELECT id, broker, account_type, display_label, trading_symbol, status, created_at, updated_at FROM trading_accounts WHERE owner_user_id = ? AND request_key = ? LIMIT 1"
      ).bind(identity.userId, requestKey).first();
      if (existing) return json({ account: existing, created: false });
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await env.TRADING_DB.prepare(
        "INSERT OR IGNORE INTO trading_accounts (id, owner_user_id, broker, account_type, display_label, trading_symbol, status, request_key, created_at, updated_at) VALUES (?, ?, 'exness', 'standard_cent', ?, 'XAUUSDc', 'pending', ?, ?, ?)"
      ).bind(id, identity.userId, displayLabel, requestKey, now, now).run();
      const account = await env.TRADING_DB.prepare(
        "SELECT id, broker, account_type, display_label, trading_symbol, status, created_at, updated_at FROM trading_accounts WHERE owner_user_id = ? AND request_key = ? LIMIT 1"
      ).bind(identity.userId, requestKey).first();
      if (!account) return json({ error: "ACCOUNT_CREATE_FAILED" }, 503);
      await env.TRADING_DB.prepare(
        "INSERT OR IGNORE INTO trading_risk_profiles (account_id, updated_at) VALUES (?, ?)"
      ).bind(account.id, now).run();
      return json({ account, created: account.id === id }, account.id === id ? 201 : 200);
    } catch {
      return json({ error: "TRADING_DATABASE_ERROR" }, 503);
    }
  }
  return json({ error: "NOT_FOUND" }, 404);
}
export default { fetch(request, env) { return handleTradingRequest(request, env); } };
