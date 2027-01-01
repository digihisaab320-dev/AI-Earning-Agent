import test from "node:test";
import assert from "node:assert/strict";
import { validateTelemetryV2 } from "../src/telemetry.js";

const valid = {
  telemetryVersion: 2, accountMode: "demo", symbol: "XAUUSDc",
  positionsComplete: true,
  symbolMetadata: {
    symbol: "XAUUSDc", digits: 2, tickSize: 0.01, tickValuePerLot: 1,
    volumeMin: 0.01, volumeStep: 0.01, volumeMax: 100, bid: 2500, ask: 2500.03
  },
  positions: [{
    positionId: "123456", symbol: "XAUUSDc", side: "buy", volume: 0.02,
    openPrice: 2499.5, stopLoss: 2498.5, currentPrice: 2500,
    openedAt: "2026-12-24T10:00:00Z"
  }]
};

test("valid complete v2 snapshot returns normalized read-only telemetry", () => {
  const result = validateTelemetryV2(valid);
  assert.equal(result.ok, true);
  assert.equal(result.recommendationOnly, true);
  assert.equal(result.symbolMetadata.spreadTicks, 3);
  assert.equal(result.positions.length, 1);
  assert.equal("ownerUserId" in result, false);
  assert.equal("accountId" in result, false);
});

test("explicit empty positions list is valid only when marked complete", () => {
  assert.equal(validateTelemetryV2({ ...valid, positions: [] }).ok, true);
  assert.equal(validateTelemetryV2({ ...valid, positionsComplete: false }).reason, "POSITIONS_SNAPSHOT_INCOMPLETE");
  assert.equal(validateTelemetryV2({ ...valid, positions: null }).reason, "POSITIONS_LIST_INVALID");
});

test("rejects unsupported versions and all non-DEMO accounts", () => {
  assert.equal(validateTelemetryV2({ ...valid, telemetryVersion: 1 }).reason, "TELEMETRY_VERSION_UNSUPPORTED");
  assert.equal(validateTelemetryV2({ ...valid, accountMode: "real" }).reason, "DEMO_ONLY");
});

test("rejects non-XAUUSD symbols and metadata mismatch", () => {
  assert.equal(validateTelemetryV2({ ...valid, symbol: "EURUSD" }).reason, "SYMBOL_NOT_SUPPORTED");
  assert.equal(validateTelemetryV2({ ...valid, symbolMetadata: { ...valid.symbolMetadata, symbol: "XAUUSD" } }).reason, "SYMBOL_METADATA_MISSING_OR_MISMATCHED");
});

test("rejects missing, zero, non-finite and inconsistent contract metadata", () => {
  assert.equal(validateTelemetryV2({ ...valid, symbolMetadata: { ...valid.symbolMetadata, tickValuePerLot: 0 } }).reason, "INVALID_SYMBOL_TICK_VALUE_PER_LOT");
  assert.equal(validateTelemetryV2({ ...valid, symbolMetadata: { ...valid.symbolMetadata, ask: 2499 } }).reason, "INVALID_SYMBOL_RANGE");
  assert.equal(validateTelemetryV2({ ...valid, symbolMetadata: { ...valid.symbolMetadata, digits: 9 } }).reason, "INVALID_SYMBOL_DIGITS");
});

test("rejects duplicate IDs, mismatched symbols and invalid positions", () => {
  const duplicate = { ...valid, positions: [valid.positions[0], valid.positions[0]] };
  assert.equal(validateTelemetryV2(duplicate).reason, "POSITION_ID_INVALID_OR_DUPLICATE");
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], symbol: "XAUUSDm" }] }).reason, "POSITION_SYMBOL_MISMATCH");
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], stopLoss: 2500 }] }).reason, "POSITION_STOP_LOSS_INVALID");
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], volume: 0 }] }).reason, "POSITION_VOLUME_INVALID");
});

test("accepts a missing stop loss for monitoring but marks exposure not risk-evaluable", () => {
  const { stopLoss, ...withoutStop } = valid.positions[0];
  const result = validateTelemetryV2({ ...valid, positions: [withoutStop] });
  assert.equal(result.ok, true);
  assert.equal(result.riskEvaluable, false);
  assert.equal(result.positions[0].stopLoss, null);
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], openedAt: "yesterday" }] }).reason, "POSITION_OPEN_TIME_INVALID");
});

test("rejects oversized position snapshots", () => {
  const positions = Array.from({ length: 51 }, (_, i) => ({ ...valid.positions[0], positionId: String(i + 1) }));
  assert.equal(validateTelemetryV2({ ...valid, positions }).reason, "POSITIONS_LIST_INVALID");
});

test("accepts terminal epoch-second timestamps without falsely labeling broker time as UTC", () => {
  assert.equal(validateTelemetryV2({
    ...valid,
    positions: [{ ...valid.positions[0], openedAt: "1798106400" }]
  }).ok, true);
});

test("rejects position volumes outside broker min/max or off the broker volume step", () => {
  assert.equal(validateTelemetryV2({
    ...valid, positions: [{ ...valid.positions[0], volume: 0.015 }]
  }).reason, "POSITION_VOLUME_OFF_BROKER_STEP");
  assert.equal(validateTelemetryV2({
    ...valid, positions: [{ ...valid.positions[0], volume: 101 }]
  }).reason, "POSITION_VOLUME_OFF_BROKER_STEP");
});


test("rejects ISO and terminal position timestamps more than 60 seconds in the future", () => {
  const futureIso = new Date(Date.now() + 120000).toISOString();
  const futureEpoch = String(Math.floor((Date.now() + 120000) / 1000));
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], openedAt: futureIso }] }).reason, "POSITION_OPEN_TIME_IN_FUTURE");
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], openedAt: futureEpoch }] }).reason, "POSITION_OPEN_TIME_IN_FUTURE");
});

test("allows small terminal clock skew and historical position timestamps", () => {
  const slightFuture = String(Math.floor((Date.now() + 30000) / 1000));
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], openedAt: slightFuture }] }).ok, true);
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], openedAt: "1609459200" }] }).ok, true);
});


test("rejects broker quotes and position prices that are not aligned to tick size", () => {
  assert.equal(validateTelemetryV2({ ...valid, symbolMetadata: { ...valid.symbolMetadata, bid: 2500.005 } }).reason, "SYMBOL_PRICE_OFF_TICK");
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], openPrice: 2499.505 }] }).reason, "POSITION_PRICE_OFF_TICK");
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], currentPrice: 2500.005 }] }).reason, "POSITION_PRICE_OFF_TICK");
});

test("rejects a stop loss that is not aligned to broker tick size", () => {
  assert.equal(validateTelemetryV2({ ...valid, positions: [{ ...valid.positions[0], stopLoss: 2498.505 }] }).reason, "POSITION_STOP_LOSS_OFF_TICK");
});

test("accepts valid multi-decimal tick sizes without floating point false rejection", () => {
  const payload = {
    ...valid,
    symbolMetadata: { ...valid.symbolMetadata, tickSize: 0.25, bid: 2500, ask: 2500.25 },
    positions: [{ ...valid.positions[0], openPrice: 2499.5, currentPrice: 2500, stopLoss: 2498.5 }]
  };
  assert.equal(validateTelemetryV2(payload).ok, true);
});
