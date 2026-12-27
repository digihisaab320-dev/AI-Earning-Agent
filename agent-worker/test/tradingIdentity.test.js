import test from "node:test";
import assert from "node:assert/strict";
import { createTradingIdentityToken } from "../src/tradingIdentity.js";

const env = {
  TRADING_IDENTITY_HMAC_SECRET: "phase-two-test-secret-with-at-least-32-bytes",
  TRADING_TOKEN_ISSUER: "myearning-ai",
  TRADING_TOKEN_AUDIENCE: "xau-trading"
};

function decodePart(part) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

test("mints short-lived identity token only for authenticated user object", async () => {
  const now = 1_800_000_000;
  const result = await createTradingIdentityToken({ id: "user-123" }, env, now);
  const [header, payload, signature] = result.token.split(".");
  const claims = decodePart(payload);
  assert.deepEqual(decodePart(header), { alg: "HS256", typ: "JWT" });
  assert.equal(claims.sub, "user-123");
  assert.equal(claims.iss, "myearning-ai");
  assert.equal(claims.aud, "xau-trading");
  assert.equal(claims.iat, now);
  assert.equal(claims.exp, now + 60);
  assert.ok(claims.jti && claims.jti.length >= 20);
  assert.ok(signature.length > 20);
  assert.equal(result.expiresAt, now + 60);
});

test("does not mint from a caller-supplied string user id", async () => {
  await assert.rejects(() => createTradingIdentityToken("victim-user", env), /AUTHENTICATED_USER_REQUIRED/);
  await assert.rejects(() => createTradingIdentityToken({}, env), /AUTHENTICATED_USER_REQUIRED/);
});

test("requires a strong signing secret and bounded token lifetime", async () => {
  await assert.rejects(() => createTradingIdentityToken({ id: "u1" }, { ...env, TRADING_IDENTITY_HMAC_SECRET: "short" }), /SECRET_NOT_CONFIGURED/);
  await assert.rejects(() => createTradingIdentityToken({ id: "u1" }, { ...env, TRADING_IDENTITY_TOKEN_TTL_SECONDS: "600" }), /TTL_INVALID/);
  await assert.rejects(() => createTradingIdentityToken({ id: "u1" }, { ...env, TRADING_IDENTITY_TOKEN_TTL_SECONDS: "10" }), /TTL_INVALID/);
});


test("staging identity assertions use the configured shared secret and staging audience", async () => {
  const now = 1_800_000_100;
  const result = await createTradingIdentityToken({ id: "user-123" }, env, now, { environment: "staging" });
  const [headerPart, payloadPart, signaturePart] = result.token.split(".");
  const claims = decodePart(payloadPart);
  assert.deepEqual(decodePart(headerPart), { alg: "HS256", typ: "JWT" });
  assert.equal(claims.sub, "user-123");
  assert.equal(claims.aud, "xau-trading-staging");
  assert.equal(claims.iat, now);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TRADING_IDENTITY_HMAC_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(Buffer.from(signaturePart, "base64url"));
  assert.equal(await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(headerPart + "." + payloadPart)), true);
});


test("accepts the minimum supported short identity token lifetime", async () => {
  const now = 1_800_000_200;
  const result = await createTradingIdentityToken(
    { id: "user-min-ttl" },
    { ...env, TRADING_IDENTITY_TOKEN_TTL_SECONDS: "15" },
    now
  );
  const claims = decodePart(result.token.split(".")[1]);
  assert.equal(claims.iat, now);
  assert.equal(claims.exp, now + 15);
  assert.equal(result.expiresAt, now + 15);
});

// Agent unit-test coverage remains isolated from the separate cross-worker integration suite.
