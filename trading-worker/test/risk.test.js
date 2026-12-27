import test from "node:test";
import assert from "node:assert/strict";
import { calculatePositionSize, evaluateDailyLossLimit } from "../src/risk.js";

const base = {
  equity: 1000, riskPercent: 0.5, entryPrice: 2500, stopLossPrice: 2499, side: "buy",
  tickSize: 0.01, tickValuePerLot: 1, minVolume: 0.01, volumeStep: 0.01,
  maxVolume: 100, maxAggregateRiskPercent: 2, existingOpenRiskMoney: 0,
  openPositionCount: 0, maxOpenPositions: 1,
  currentSpreadTicks: 1, maxSpreadTicks: 30
};

test("sizes volume from current equity and percentage risk", () => {
  const result = calculatePositionSize(base);
  assert.equal(result.decision, "TRADE");
  assert.equal(result.riskBudgetMoney, 5);
  assert.equal(result.volume, 0.05);
  assert.equal(result.estimatedRiskMoney, 5);
});

test("capital changes automatically change the cash risk budget", () => {
  const small = calculatePositionSize({ ...base, equity: 200 });
  const large = calculatePositionSize({ ...base, equity: 2000 });
  assert.equal(small.riskBudgetMoney, 1);
  assert.equal(large.riskBudgetMoney, 10);
  assert.equal(large.volume, small.volume * 10);
});

test("minimum broker volume is never forced when it breaches risk", () => {
  const result = calculatePositionSize({ ...base, equity: 10, minVolume: 0.01 });
  assert.equal(result.decision, "NO_TRADE");
  assert.equal(result.reason, "MIN_VOLUME_EXCEEDS_RISK");
});

test("stop-loss must be on the protective side of the entry", () => {
  assert.equal(calculatePositionSize({ ...base, side: "buy", stopLossPrice: 2501 }).reason, "INVALID_STOP_DIRECTION");
  assert.equal(calculatePositionSize({ ...base, side: "sell", stopLossPrice: 2501 }).decision, "TRADE");
  assert.equal(calculatePositionSize({ ...base, side: "sell", stopLossPrice: 2499 }).reason, "INVALID_STOP_DIRECTION");
  assert.equal(calculatePositionSize({ ...base, side: "unknown" }).reason, "INVALID_SIDE");
});

test("invalid or missing broker contract values fail closed", () => {
  for (const patch of [{ tickValuePerLot: 0 }, { tickSize: undefined }, { minVolume: -1 }]) {
    assert.equal(calculatePositionSize({ ...base, ...patch }).decision, "NO_TRADE");
  }
});

test("risk percentages accept the configured 0.01 to 100 percent range and reject outside it", () => {
  assert.equal(calculatePositionSize({ ...base, equity: 1000, minVolume: 0.0001, volumeStep: 0.0001, riskPercent: 0.01, maxAggregateRiskPercent: 5 }).decision, "TRADE");
  const maximumConfigured = calculatePositionSize({ ...base, equity: 1000, minVolume: 0.0001, volumeStep: 0.0001, riskPercent: 100, maxAggregateRiskPercent: 5 });
  assert.equal(maximumConfigured.decision, "TRADE");
  assert.equal(maximumConfigured.riskBudgetMoney, 1000);
  assert.ok(maximumConfigured.estimatedRiskMoney <= 50, "the separate five-percent aggregate cap remains authoritative");
  assert.equal(calculatePositionSize({ ...base, riskPercent: 0.009 }).reason, "RISK_LIMIT_OUT_OF_RANGE");
  assert.equal(calculatePositionSize({ ...base, riskPercent: 100.01, maxAggregateRiskPercent: 5 }).reason, "RISK_LIMIT_OUT_OF_RANGE");
  assert.equal(calculatePositionSize({ ...base, riskPercent: 1, maxAggregateRiskPercent: 5.01 }).reason, "RISK_LIMIT_OUT_OF_RANGE");
});

test("the separate five-percent aggregate cap stays independent when omitted", () => {
  const lowPerTradeRisk = calculatePositionSize({
    ...base, riskPercent: 0.01, minVolume: 0.0001, volumeStep: 0.0001,
    maxAggregateRiskPercent: undefined
  });
  assert.equal(lowPerTradeRisk.decision, "TRADE");
  assert.equal(lowPerTradeRisk.aggregateRiskCapMoney, 50);
});

test("aggregate open risk constrains a new position", () => {
  const result = calculatePositionSize({ ...base, existingOpenRiskMoney: 18, maxAggregateRiskPercent: 2 });
  assert.equal(result.decision, "TRADE");
  assert.ok(result.aggregateRiskAfterTradeMoney <= result.aggregateRiskCapMoney);
});

test("existing aggregate risk at cap blocks new trades", () => {
  assert.equal(calculatePositionSize({ ...base, existingOpenRiskMoney: 20, maxAggregateRiskPercent: 2 }).reason, "AGGREGATE_RISK_CAP_REACHED");
});

test("volume rounds down to broker step and never above budget", () => {
  const result = calculatePositionSize({ ...base, riskPercent: 0.53 });
  assert.equal(result.decision, "TRADE");
  assert.equal(result.volume, 0.05);
  assert.ok(result.estimatedRiskMoney <= result.riskBudgetMoney);
});

test("spread guard blocks trades beyond configured threshold", () => {
  assert.equal(calculatePositionSize({ ...base, currentSpreadTicks: 4, maxSpreadTicks: 3 }).reason, "SPREAD_LIMIT_EXCEEDED");
});

test("zero stop distance and malformed spread fail closed", () => {
  assert.equal(calculatePositionSize({ ...base, stopLossPrice: base.entryPrice }).reason, "INVALID_STOP_DISTANCE");
  assert.equal(calculatePositionSize({ ...base, currentSpreadTicks: -1 }).decision, "NO_TRADE");
});

test("no-trade result is returned when a zero risk budget is configured", () => {
  assert.equal(calculatePositionSize({ ...base, riskPercent: 0 }).reason, "INVALID_RISK_PERCENT");
});


test("missing aggregate exposure or spread limits fail closed", () => {
  assert.equal(calculatePositionSize({ ...base, existingOpenRiskMoney: undefined }).reason, "INVALID_EXISTING_RISK");
  assert.equal(calculatePositionSize({ ...base, currentSpreadTicks: undefined }).reason, "INVALID_SPREAD_INPUT");
  assert.equal(calculatePositionSize({ ...base, maxSpreadTicks: undefined }).reason, "INVALID_SPREAD_INPUT");
  assert.equal(calculatePositionSize({ ...base, maxSpreadTicks: Number.POSITIVE_INFINITY }).reason, "INVALID_SPREAD_INPUT");
});


test("a stop distance microscopically above a whole tick still rounds upward", () => {
  const result = calculatePositionSize({ ...base, stopLossPrice: 2498.999999999995 });
  assert.equal(result.decision, "TRADE");
  assert.equal(result.stopTicks, 101);
  assert.ok(result.estimatedRiskMoney <= result.riskBudgetMoney);
});

test("off-grid stop distances round up conservatively before sizing", () => {
  const result = calculatePositionSize({ ...base, stopLossPrice: 2498.999 });
  assert.equal(result.decision, "TRADE");
  assert.equal(result.stopTicks, 101);
  assert.ok(result.estimatedRiskMoney <= result.riskBudgetMoney);
});


test("floating-point epsilon cannot round volume up to the broker step", () => {
  const riskPerLot = 5 / (0.01 * 100 * (1 - 5e-11));
  const result = calculatePositionSize({
    ...base,
    tickValuePerLot: riskPerLot,
    minVolume: 0.01,
    volumeStep: 0.01
  });
  assert.equal(result.decision, "NO_TRADE");
  assert.equal(result.reason, "MIN_VOLUME_EXCEEDS_RISK");
});

test("per-account maximum open positions blocks another position at the configured count", () => {
  const allowed = calculatePositionSize({ ...base, openPositionCount: 0, maxOpenPositions: 1 });
  assert.equal(allowed.decision, "TRADE");
  assert.equal(allowed.openPositionCount, 0);
  assert.equal(allowed.maxOpenPositions, 1);

  const blocked = calculatePositionSize({ ...base, openPositionCount: 1, maxOpenPositions: 1 });
  assert.equal(blocked.decision, "NO_TRADE");
  assert.equal(blocked.reason, "MAX_OPEN_POSITIONS_REACHED");

  const secondAllowed = calculatePositionSize({ ...base, openPositionCount: 1, maxOpenPositions: 2 });
  assert.equal(secondAllowed.decision, "TRADE");
  const thirdBlocked = calculatePositionSize({ ...base, openPositionCount: 3, maxOpenPositions: 3 });
  assert.equal(thirdBlocked.reason, "MAX_OPEN_POSITIONS_REACHED");
});

test("invalid open-position counts or configured limits fail closed", () => {
  for (const patch of [
    { openPositionCount: undefined, maxOpenPositions: 1 },
    { openPositionCount: 0, maxOpenPositions: undefined },
    { openPositionCount: -1, maxOpenPositions: 1 },
    { openPositionCount: 1.5, maxOpenPositions: 2 },
    { openPositionCount: 0, maxOpenPositions: 0 },
    { openPositionCount: 0, maxOpenPositions: 4 },
    { openPositionCount: Number.NaN, maxOpenPositions: 1 }
  ]) {
    assert.equal(calculatePositionSize({ ...base, ...patch }).reason, "INVALID_POSITION_COUNT_LIMIT");
  }
});

test("daily loss gate blocks at or beyond the owner-configured limit", () => {
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: 1.99, dailyLossLimitPercent: 2 }).decision, "RISK_WITHIN_LIMITS");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: 2, dailyLossLimitPercent: 2 }).reason, "DAILY_LOSS_LIMIT_REACHED");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: 4, dailyLossLimitPercent: 2 }).reason, "DAILY_LOSS_LIMIT_REACHED");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: 0, dailyLossLimitPercent: 0.01 }).decision, "RISK_WITHIN_LIMITS");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: 1, dailyLossLimitPercent: 100 }).decision, "RISK_WITHIN_LIMITS");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: 1, dailyLossLimitPercent: 100.01 }).reason, "INVALID_DAILY_LOSS_LIMIT");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: -1, dailyLossLimitPercent: 2 }).reason, "INVALID_DAILY_LOSS");
  assert.equal(evaluateDailyLossLimit({ dailyLossPercent: Number.NaN, dailyLossLimitPercent: 2 }).reason, "INVALID_DAILY_LOSS");
});
