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
    return Object.freeze({ userId: claims.sub });
  } catch { return null; }
}
export async function handleTradingRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return json({ ok: true, service: "myearning-trading-worker", tradingExecutionEnabled: false });
  }
  if (request.method === "GET" && url.pathname === "/v1/me") {
    const authorization = request.headers.get("authorization") || "";
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(authorization);
    const identity = match ? await verifyIdentityToken(match[1], env) : null;
    if (!identity) return json({ error: "UNAUTHORIZED" }, 401);
    return json({ userId: identity.userId, tradingExecutionEnabled: false });
  }
  return json({ error: "NOT_FOUND" }, 404);
}
export default { fetch(request, env) { return handleTradingRequest(request, env); } };
