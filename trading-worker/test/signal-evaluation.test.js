import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDemoSignal } from "../src/signal-evaluation.js";

const valid = {
  accountMode: "demo", symbol: "XAUUSD", heartbeatFresh: true, signalFresh: true,
  riskProfileOwnerConfirmed: true, riskProfileEnabled: true,
  dailyRiskBaselineVerified: true, dailyRiskFresh: true,
  dailyLossPercent: 0.2, dailyLossLimitPercent: 2,
  equity: 1000, riskPercent: 0.5, entryPrice: 2500, stopLossPrice: 2499, side: "buy",
  tickSize: 0.01, tickValuePerLot: 1, minVolume: 0.01, volumeStep: 0.01,
  maxVolume: 100, existingOpenRiskMoney: 0, maxAggregateRiskPercent: 5,
  currentSpreadTicks: 1, maxSpreadTicks: 30, openPositionCount: 0, maxOpenPositions: 1
};

test("valid inputs return a read-only DEMO recommendation with bounded sizing", () => {
  const result = evaluateDemoSignal(valid);
  assert.equal(result.decision, "TRADE");
  assert.equal(result.recommendationOnly, true);
  assert.equal(result.sizing.volume, 0.05);
  assert.ok(result.sizing.aggregateRiskAfterTradeMoney <= result.sizing.aggregateRiskCapMoney);
});
test("live/unknown account mode always fails closed", () => {
  for (const accountMode of ["real", "unknown", undefined]) assert.equal(evaluateDemoSignal({ ...valid, accountMode }).reason, "DEMO_ONLY");
});
test("only XAUUSD symbols are accepted", () => assert.equal(evaluateDemoSignal({ ...valid, symbol: "EURUSD" }).reason, "SYMBOL_NOT_SUPPORTED"));
test("missing or stale heartbeat and signal fail closed", () => {
  assert.equal(evaluateDemoSignal({ ...valid, heartbeatFresh: false }).reason, "HEARTBEAT_STALE_OR_MISSING");
  assert.equal(evaluateDemoSignal({ ...valid, signalFresh: false }).reason, "SIGNAL_STALE_OR_MISSING");
});
test("unconfirmed or disabled owner risk profile fails closed", () => {
  assert.equal(evaluateDemoSignal({ ...valid, riskProfileOwnerConfirmed: false }).reason, "RISK_PROFILE_NOT_OWNER_CONFIRMED");
  assert.equal(evaluateDemoSignal({ ...valid, riskProfileEnabled: false }).reason, "RISK_PROFILE_DISABLED");
});
test("unverified or stale daily risk fails closed", () => {
  assert.equal(evaluateDemoSignal({ ...valid, dailyRiskBaselineVerified: false }).reason, "DAILY_RISK_BASELINE_UNVERIFIED");
  assert.equal(evaluateDemoSignal({ ...valid, dailyRiskFresh: false }).reason, "DAILY_RISK_DATA_STALE");
});
test("daily loss at or above configured limit blocks the recommendation", () => {
  const result = evaluateDemoSignal({ ...valid, dailyLossPercent: 2 });
  assert.equal(result.decision, "NO_TRADE");
  assert.equal(result.reason, "DAILY_LOSS_LIMIT_REACHED");
});
test("unknown broker metadata, excessive spread and minimum-lot risk fail closed", () => {
  assert.equal(evaluateDemoSignal({ ...valid, tickValuePerLot: undefined }).reason, "INVALID_TICK_VALUE_PER_LOT");
  assert.equal(evaluateDemoSignal({ ...valid, currentSpreadTicks: 31 }).reason, "SPREAD_LIMIT_EXCEEDED");
  assert.equal(evaluateDemoSignal({ ...valid, equity: 10 }).reason, "MIN_VOLUME_EXCEEDS_RISK");
});
test("position count and aggregate risk guards remain authoritative", () => {
  assert.equal(evaluateDemoSignal({ ...valid, openPositionCount: 1 }).reason, "MAX_OPEN_POSITIONS_REACHED");
  assert.equal(evaluateDemoSignal({ ...valid, existingOpenRiskMoney: 50 }).reason, "AGGREGATE_RISK_CAP_REACHED");
});
test("missing exposure fails closed", () => assert.equal(evaluateDemoSignal({ ...valid, existingOpenRiskMoney: undefined }).reason, "INVALID_EXISTING_RISK"));
test("result is explicitly recommendation-only and has no execution instructions", () => {
  const result = evaluateDemoSignal(valid);
  assert.equal(result.recommendationOnly, true);
  assert.equal("order" in result, false);
  assert.equal("execute" in result, false);
  assert.equal("command" in result, false);
});
