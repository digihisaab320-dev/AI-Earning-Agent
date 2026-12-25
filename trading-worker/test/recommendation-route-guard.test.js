import test from "node:test";
import assert from "node:assert/strict";
import { handleTradingRequest } from "../src/index.js";

test("signal and recommendation HTTP routes remain unavailable until trusted baseline gates pass", async () => {
  const env = {};
  for (const path of ["/v1/signals/evaluate", "/v1/recommendations", "/v1/accounts/account-1/recommendations"]) {
    const response = await handleTradingRequest(new Request("https://trading.test" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ownerUserId: "attacker-controlled",
        accountId: "account-1",
        dailyRiskBaselineVerified: true,
        riskProfileOwnerConfirmed: true
      })
    }), env);
    assert.equal(response.status, 404, path + " must not be exposed prematurely");
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  }
});

test("health continues to report that execution is disabled", async () => {
  const response = await handleTradingRequest(new Request("https://trading.test/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "myearning-trading-worker",
    tradingExecutionEnabled: false
  });
});
