const encoder = new TextEncoder();
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 310000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}
function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, material, 256
  );
  return new Uint8Array(bits);
}
async function credentialsKey(env) {
  if (!env.USER_CREDENTIALS_ENCRYPTION_KEY) throw new Error("CREDENTIAL_ENCRYPTION_NOT_CONFIGURED");
  const raw = fromBase64(env.USER_CREDENTIALS_ENCRYPTION_KEY);
  if (raw.length !== 32) throw new Error("CREDENTIAL_ENCRYPTION_KEY_INVALID");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encryptSecret(env, plaintext) {
  const key = await credentialsKey(env);
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext));
  return toBase64(iv) + "." + toBase64(new Uint8Array(ciphertext));
}
async function decryptSecret(env, stored) {
  const [ivText, cipherText] = String(stored).split(".");
  if (!ivText || !cipherText) throw new Error("CREDENTIAL_CIPHERTEXT_INVALID");
  const key = await credentialsKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(ivText) }, key, fromBase64(cipherText));
  return new TextDecoder().decode(plaintext);
}

export async function encryptUserProviderCredential(env, provider, apiKey) {
  if (!["gemini", "openai"].includes(provider)) throw new Error("UNSUPPORTED_PROVIDER");
  if (typeof apiKey !== "string" || apiKey.trim().length < 20 || apiKey.trim().length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("INVALID_API_KEY");
  }
  return encryptSecret(env, apiKey.trim());
}

// Load only the authenticated user's provider credential. The plaintext key
// remains server-side and is returned only to the calling Worker function.
export async function loadUserProviderCredential(env, userId) {
  if (!userId) throw new Error("USER_ID_REQUIRED");
  const settings = await env.DB.prepare(
    "SELECT selected_provider,fallback_provider FROM user_agent_settings WHERE user_id=?"
  ).bind(userId).first();
  const primaryProvider = settings?.selected_provider || "gemini";
  const fallbackProvider = settings?.fallback_provider || null;
  const providers = [primaryProvider, fallbackProvider].filter((provider, index, list) => provider && list.indexOf(provider) === index);
  const credentials = [];
  for (const provider of providers) {
    const row = await env.DB.prepare(
      "SELECT provider,encrypted_api_key FROM provider_credentials WHERE user_id=? AND provider=?"
    ).bind(userId, provider).first();
    if (row) credentials.push({ provider: row.provider, apiKey: await decryptSecret(env, row.encrypted_api_key) });
  }
  if (!credentials.length) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
  return { primary: credentials[0], fallback: credentials[1] || null };
}
async function readJson(request) {
  // Content-Length is optional and may be inaccurate; enforce the limit on the
  // actual UTF-8 payload before parsing so oversized bodies cannot bypass it.
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) return null;
    const body = JSON.parse(raw);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch { return null; }
}
function cleanEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, 254);
}

async function isRateLimited(env, bucket, limit) {
  const bucketKey = toBase64(await digest(bucket));
  const row = await env.DB.prepare(
    "INSERT INTO auth_rate_limits(bucket_key,window_started_at,attempts) VALUES(?,unixepoch(),1) " +
    "ON CONFLICT(bucket_key) DO UPDATE SET " +
    "attempts=CASE WHEN window_started_at<=unixepoch()-600 THEN 1 ELSE attempts+1 END," +
    "window_started_at=CASE WHEN window_started_at<=unixepoch()-600 THEN unixepoch() ELSE window_started_at END " +
    "RETURNING attempts"
  ).bind(bucketKey).first();
  return Number(row?.attempts || 0) > limit;
}
function requestIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}
async function createSession(env, userId) {
  const token = toBase64(randomBytes(32)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const tokenHash = toBase64(await digest(token));
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO user_sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
    .bind(crypto.randomUUID(), userId, tokenHash, expiresAt, new Date().toISOString()).run();
  return { token, expiresAt };
}
export async function authenticateUser(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_\-]+)$/);
  if (!match) return null;
  const tokenHash = toBase64(await digest(match[1]));
  const row = await env.DB.prepare(
    "SELECT u.id,u.email FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.disabled_at IS NULL"
  ).bind(tokenHash, new Date().toISOString()).first();
  return row || null;
}
async function authRoute(request, env, url) {
  if (url.pathname === "/v1/auth/register" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    if (await isRateLimited(env, "register:" + requestIp(request), 5)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const email = cleanEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    if (!EMAIL_RE.test(email)) return reply({ error: "INVALID_EMAIL" }, 400);
    if (password.length < 12 || password.length > 128) return reply({ error: "PASSWORD_MUST_BE_12_TO_128_CHARACTERS" }, 400);
    const exists = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
    if (exists) return reply({ error: "ACCOUNT_UNAVAILABLE" }, 409);
    const userId = crypto.randomUUID();
    const salt = randomBytes(16);
    const hash = await passwordHash(password, salt);
    try {
      await env.DB.prepare("INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)")
        .bind(userId, email, toBase64(hash), toBase64(salt), new Date().toISOString()).run();
    } catch {
      return reply({ error: "ACCOUNT_CREATE_FAILED" }, 409);
    }
    await env.DB.prepare("INSERT INTO user_agent_settings(user_id,automation_paused,emergency_stop,updated_at) VALUES(?,1,0,?)")
      .bind(userId, new Date().toISOString()).run();
    const session = await createSession(env, userId);
    return reply({ user: { id: userId, email }, session });
  }
  if (url.pathname === "/v1/auth/login" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    const email = cleanEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    if (await isRateLimited(env, "login:" + requestIp(request) + ":" + email, 10)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const user = await env.DB.prepare("SELECT id,email,password_hash,password_salt FROM users WHERE email=?")
      .bind(email).first();
    if (password.length > 128) return reply({ error: "INVALID_EMAIL_OR_PASSWORD" }, 401);
    let candidate, expectedHash;
    try {
      const salt = user ? fromBase64(user.password_salt) : new Uint8Array(16);
      expectedHash = user ? fromBase64(user.password_hash) : new Uint8Array(32);
      candidate = await passwordHash(password, salt);
    } catch { return reply({ error: "INVALID_EMAIL_OR_PASSWORD" }, 401); }
    if (!user || !constantTimeEqual(candidate, expectedHash)) return reply({ error: "INVALID_EMAIL_OR_PASSWORD" }, 401);
    const session = await createSession(env, user.id);
    return reply({ user: { id: user.id, email: user.email }, session });
  }
  if (url.pathname === "/v1/auth/logout" && request.method === "POST") {
    const user = await authenticateUser(request, env);
    if (!user) return reply({ error: "UNAUTHORIZED" }, 401);
    const token = (request.headers.get("authorization") || "").slice(7);
    await env.DB.prepare("UPDATE user_sessions SET revoked_at=? WHERE token_hash=? AND user_id=?")
      .bind(new Date().toISOString(), toBase64(await digest(token)), user.id).run();
    return reply({ ok: true });
  }
  if (url.pathname === "/v1/auth/me" && request.method === "GET") {
    const user = await authenticateUser(request, env);
    return user ? reply({ user }) : reply({ error: "UNAUTHORIZED" }, 401);
  }
  return null;
}
async function providerRoute(request, env, url, user) {
  if (url.pathname === "/v1/providers" && request.method === "GET") {
    const settings = await env.DB.prepare("SELECT selected_provider,fallback_provider,updated_at FROM user_agent_settings WHERE user_id=?")
      .bind(user.id).first();
    const rows = await env.DB.prepare("SELECT provider,updated_at FROM provider_credentials WHERE user_id=?")
      .bind(user.id).all();
    const availableProviders = (rows.results || []).map(row => row.provider);
    const selected = settings?.selected_provider || "gemini";
    return reply({
      provider: selected,
      fallbackProvider: settings?.fallback_provider || null,
      configured: availableProviders.includes(selected),
      availableProviders,
      updatedAt: settings?.updated_at || null
    });
  }
  if (url.pathname === "/v1/providers" && request.method === "PUT") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    const provider = String(body.provider || "").toLowerCase();
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!["gemini", "openai"].includes(provider)) return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (apiKey.length < 20 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) return reply({ error: "INVALID_API_KEY" }, 400);
    let encrypted;
    try { encrypted = await encryptSecret(env, apiKey); }
    catch (error) { return reply({ error: error.message || "CREDENTIAL_ENCRYPTION_FAILED" }, 503); }
    const updatedAt = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES(?,?,?,?) " +
      "ON CONFLICT(user_id,provider) DO UPDATE SET encrypted_api_key=excluded.encrypted_api_key,updated_at=excluded.updated_at"
    ).bind(user.id, provider, encrypted, updatedAt).run();
    await env.DB.prepare("UPDATE user_agent_settings SET selected_provider=?,fallback_provider=CASE WHEN fallback_provider=? THEN NULL ELSE fallback_provider END,updated_at=? WHERE user_id=?")
      .bind(provider, provider, updatedAt, user.id).run();
    return reply({ ok: true, provider, configured: true });
  }
  if (url.pathname === "/v1/providers/selection" && request.method === "PUT") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    const provider = String(body.provider || "").toLowerCase();
    const fallbackProvider = body.fallbackProvider == null || body.fallbackProvider === ""
      ? null : String(body.fallbackProvider).toLowerCase();
    if (!["gemini", "openai"].includes(provider)) return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (fallbackProvider && (!["gemini", "openai"].includes(fallbackProvider) || fallbackProvider === provider)) {
      return reply({ error: "INVALID_FALLBACK_PROVIDER" }, 400);
    }
    const primaryKey = await env.DB.prepare("SELECT 1 AS configured FROM provider_credentials WHERE user_id=? AND provider=?")
      .bind(user.id, provider).first();
    if (!primaryKey) return reply({ error: "SELECTED_PROVIDER_KEY_NOT_CONFIGURED" }, 409);
    if (fallbackProvider) {
      const fallbackKey = await env.DB.prepare("SELECT 1 AS configured FROM provider_credentials WHERE user_id=? AND provider=?")
        .bind(user.id, fallbackProvider).first();
      if (!fallbackKey) return reply({ error: "FALLBACK_PROVIDER_KEY_NOT_CONFIGURED" }, 409);
    }
    await env.DB.prepare("UPDATE user_agent_settings SET selected_provider=?,fallback_provider=?,updated_at=? WHERE user_id=?")
      .bind(provider, fallbackProvider, new Date().toISOString(), user.id).run();
    return reply({ ok: true, provider, fallbackProvider });
  }
  if (url.pathname === "/v1/providers" && request.method === "DELETE") {
    const provider = url.searchParams.get("provider");
    if (provider && !["gemini", "openai"].includes(provider)) return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (provider) {
      await env.DB.prepare("DELETE FROM provider_credentials WHERE user_id=? AND provider=?").bind(user.id, provider).run();
      const other = provider === "gemini" ? "openai" : "gemini";
      await env.DB.prepare("UPDATE user_agent_settings SET " +
        "selected_provider=CASE WHEN selected_provider=? AND EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=? AND provider=?) THEN ? ELSE selected_provider END," +
        "fallback_provider=CASE WHEN fallback_provider=? THEN NULL ELSE fallback_provider END,updated_at=? WHERE user_id=?")
        .bind(provider, user.id, other, other, provider, new Date().toISOString(), user.id).run();
    } else {
      await env.DB.prepare("DELETE FROM provider_credentials WHERE user_id=?").bind(user.id).run();
      await env.DB.prepare("UPDATE user_agent_settings SET fallback_provider=NULL,updated_at=? WHERE user_id=?")
        .bind(new Date().toISOString(), user.id).run();
    }
    return reply({ ok: true, configured: false });
  }
  if (url.pathname === "/v1/providers/test" && request.method === "POST") {
    if (await isRateLimited(env, "provider-test:" + user.id, 8)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const body = await readJson(request);
    if (request.headers.get("content-length") && Number(request.headers.get("content-length")) > 8192) return reply({ error: "INVALID_JSON" }, 400);
    const settings = await env.DB.prepare("SELECT selected_provider FROM user_agent_settings WHERE user_id=?").bind(user.id).first();
    const provider = String(body?.provider || settings?.selected_provider || "gemini").toLowerCase();
    if (!["gemini", "openai"].includes(provider)) return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    const row = await env.DB.prepare("SELECT provider,encrypted_api_key FROM provider_credentials WHERE user_id=? AND provider=?")
      .bind(user.id, provider).first();
    if (!row) return reply({ error: "PROVIDER_NOT_CONFIGURED" }, 409);
    let key;
    try { key = await decryptSecret(env, row.encrypted_api_key); }
    catch { return reply({ error: "CREDENTIAL_DECRYPTION_FAILED" }, 503); }
    let response;
    if (row.provider === "gemini") {
      response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK only." }] }], generationConfig: { maxOutputTokens: 8 } })
      });
    } else {
      response = await fetch("https://api.openai.com/v1/models", { headers: { authorization: "Bearer " + key } });
    }
    if (!response.ok) return reply({ ok: false, error: response.status === 401 || response.status === 403 ? "PROVIDER_AUTH_FAILED" : response.status === 429 ? "PROVIDER_QUOTA_EXCEEDED" : "PROVIDER_REQUEST_FAILED", provider: row.provider }, 502);
    return reply({ ok: true, provider: row.provider, message: "Provider connection verified." });
  }
  return null;
}
export async function routeUserAuth(request, env, url) {
  const auth = await authRoute(request, env, url);
  if (auth) return auth;
  if (url.pathname.startsWith("/v1/providers")) {
    const user = await authenticateUser(request, env);
    if (!user) return reply({ error: "UNAUTHORIZED" }, 401);
    const provider = await providerRoute(request, env, url, user);
    if (provider) return provider;
  }
  return null;
}
