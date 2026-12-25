import test from "node:test";
import assert from "node:assert/strict";
import { createTradingIdentityToken } from "../agent-worker/src/tradingIdentity.js";
import { verifyIdentityToken } from "../trading-worker/trading-worker/src/index.js";

// Test-only secret; never reused by either deployed staging Worker.\nconst sharedSecret = "cross-worker-staging-secret-with-at-least-32-bytes";

test("Agent-issued staging identity assertion is accepted only by matching Trading staging verifier", async () => {
  const now = 1_800_000_000;
  const issuerEnv = {
    TRADING_IDENTITY_HMAC_SECRET: sharedSecret,
    TRADING_TOKEN_ISSUER: "myearning-ai",
    TRADING_TOKEN_AUDIENCE: "xau-trading"
  };
  const tradingStagingEnv = {
    TRADING_IDENTITY_HMAC_SECRET: sharedSecret,
    TRADING_TOKEN_ISSUER: "myearning-ai",
    TRADING_TOKEN_AUDIENCE: "xau-trading-staging"
  };
  const issued = await createTradingIdentityToken(
    { id: "owner-staging-42" }, issuerEnv, now, { environment: "staging" }
  );

  const accepted = await verifyIdentityToken(issued.token, tradingStagingEnv, now + 1);
  assert.ok(accepted, "matching Trading staging verifier must accept the Agent-issued token");
  assert.equal(accepted.userId, "owner-staging-42");
  assert.equal(accepted.expiresAt, now + 60);
  assert.match(accepted.jti, /^[0-9a-f-]{36}$/i);
  assert.equal(await verifyIdentityToken(issued.token, tradingStagingEnv, now + 61), null, "expired identity token must be rejected");

  assert.equal(await verifyIdentityToken(issued.token, {
    ...tradingStagingEnv, TRADING_TOKEN_AUDIENCE: "xau-trading"
  }, now + 1), null, "production audience must reject staging token");

  assert.equal(await verifyIdentityToken(issued.token, {
    ...tradingStagingEnv, TRADING_IDENTITY_HMAC_SECRET: "different-secret-with-at-least-32-bytes"
  }, now + 1), null, "different HMAC secret must reject token");
});
