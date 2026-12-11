import test from "node:test";
import assert from "node:assert/strict";
import { getPersonalTwelveDataSnapshot } from "../src/xauTwelveData.js";

const now = Date.parse("2026-12-09T12:00:00.000Z");
function payload(values) { return { ok: true, async json() { return { meta: { symbol: "XAU/USD" }, values }; } }; }
function candle(datetime, open = "4200.00", high = "4202.00", low = "4199.00", close = "4201.00") {
  return { datetime, open, high, low, close, volume: "123" };
}

test("fresh completed Twelve Data candles are returned as unverified context only", async () => {
  const result = await getPersonalTwelveDataSnapshot("test-api-key-123456", async url => {
    assert.match(url, /symbol=XAU%2FUSD/);
    assert.match(url, /interval=5min/);
    assert.match(url, /timezone=UTC/);
    return payload([candle("2026-12-09 11:50:00"), candle("2026-12-09 11:55:00")]);
  }, now);
  assert.equal(result.available, true);
  assert.equal(result.count, 2);
  assert.equal(result.bars.at(-1).close, 4201);
  assert.equal(result.brokerVerified, false);
  assert.equal(result.tradable, false);
  assert.equal(result.signal, "NO_TRADE");
  assert.match(result.signalReason, /not a verified Exness MT5 feed/);
});

test("current incomplete candle is excluded", async () => {
  const result = await getPersonalTwelveDataSnapshot("test-api-key-123456", async () =>
    payload([candle("2026-12-09 11:50:00"), candle("2026-12-09 11:55:00"), candle("2026-12-09 12:00:00")]), now);
  assert.equal(result.available, true);
  assert.equal(result.count, 2);
  assert.equal(result.bars.at(-1).t, Date.parse("2026-12-09T11:55:00.000Z"));
});

test("stale completed candles are rejected", async () => {
  const result = await getPersonalTwelveDataSnapshot("test-api-key-123456", async () =>
    payload([candle("2026-12-09 11:40:00")]), now);
  assert.equal(result.available, false);
  assert.equal(result.status, "stale");
  assert.equal(result.signal, "NO_TRADE");
});

test("provider quota and API errors are sanitized", async () => {
  const result = await getPersonalTwelveDataSnapshot("test-api-key-123456", async () => ({
    ok: true, async json() { return { status: "error", code: 429, message: "API credits exhausted" }; }
  }), now);
  assert.equal(result.available, false);
  assert.equal(result.providerErrorCode, "PROVIDER_QUOTA_OR_RATE_LIMIT");
  assert.equal(JSON.stringify(result).includes("test-api-key"), false);
});

test("network failures fail closed", async () => {
  const result = await getPersonalTwelveDataSnapshot("test-api-key-123456", async () => { throw new Error("offline"); }, now);
  assert.equal(result.status, "unavailable");
  assert.equal(result.signal, "NO_TRADE");
});

test("missing key never calls provider", async () => {
  let called = false;
  const result = await getPersonalTwelveDataSnapshot("", async () => { called = true; }, now);
  assert.equal(called, false);
  assert.equal(result.status, "not_configured");
});
