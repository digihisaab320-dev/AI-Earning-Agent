const encoder = new TextEncoder();
const MAX_TRADING_TOKEN_TTL_SECONDS = 60;
function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function encodeJson(value) { return base64Url(encoder.encode(JSON.stringify(value))); }

/**
 * Creates a short-lived, server-to-server identity assertion for the isolated
 * Trading Worker. Call only after authenticateUser() succeeds; never expose
 * the HMAC secret or mint tokens from client-supplied user IDs.
 */
export async function createTradingIdentityToken(authenticatedUser, env, nowSeconds = Math.floor(Date.now() / 1000), options = {}) {
  const userId = authenticatedUser?.id;
  const isStaging = options.environment === "staging";
  const secret = String(isStaging ? env.TRADING_STAGING_IDENTITY_HMAC_SECRET || "" : env.TRADING_IDENTITY_HMAC_SECRET || "");
  if (typeof userId !== "string" || userId.length < 1 || userId.length > 128) {
    throw new Error("AUTHENTICATED_USER_REQUIRED");
  }
  if (secret.length < 32) throw new Error("TRADING_IDENTITY_SECRET_NOT_CONFIGURED");
  const ttl = Number(env.TRADING_IDENTITY_TOKEN_TTL_SECONDS || 60);
  if (!Number.isInteger(ttl) || ttl < 15 || ttl > MAX_TRADING_TOKEN_TTL_SECONDS) {
    throw new Error("TRADING_IDENTITY_TTL_INVALID");
  }
  const header = encodeJson({ alg: "HS256", typ: "JWT" });
  const payload = encodeJson({
    iss: env.TRADING_TOKEN_ISSUER || "myearning-ai",
    aud: isStaging ? "xau-trading-staging" : (env.TRADING_TOKEN_AUDIENCE || "xau-trading"),
    sub: userId,
    iat: nowSeconds,
    exp: nowSeconds + ttl,
    jti: crypto.randomUUID()
  });
  const signingInput = header + "." + payload;
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  return { token: signingInput + "." + base64Url(new Uint8Array(signature)), expiresAt: nowSeconds + ttl };
}
