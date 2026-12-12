import test from "node:test";
import assert from "node:assert/strict";
import { getXauMarketSnapshot } from "../src/xauMarket.js";

const now = Date.parse("2026-12-09T12:00:00.000Z");
function response(payload, ok = true) {
  return { ok, async json() { return payload; } };
}
function fetcherFor(spot, intraday) {
  return async url => url.includes("/spot") ? response(spot) : response(intraday);
}
const freshSpot = {
  spot_usd_oz: 4200.25,
  price_as_of: "2026-12-09T11:59:30.000Z",
  updated_at: "2026-12-09T11:59:35.000Z",
  data_state: { status: "fresh", age_seconds: 30 }
};
const freshIntraday = {
  data_state: { status: "fresh" },
  coverage_seconds: 4 * 60 * 60,
  points: Array.from({ length: 121 }, (_, i) => ({ t: Math.floor(now / 1000) - (121 - i) * 120, p: 4200 + i / 10 }))
};

test("fresh indicative quote is returned but never becomes a BUY or SELL call", async () => {
  const result = await getXauMarketSnapshot(fetcherFor(freshSpot, freshIntraday), now);
  assert.equal(result.available, true);
  assert.equal(result.spotUsdPerTroyOunce, 4200.25);
  assert.equal(result.intraday.available, true);
  assert.equal(result.intraday.sampleIntervalMinutes, 2);
  assert.equal(result.signal, "NO_TRADE");
  assert.match(result.signalReason, /not an Exness tradable bid\/ask/);
});

test("stale spot quote is suppressed", async () => {
  const stale = { ...freshSpot, data_state: { status: "stale", age_seconds: 900 } };
  const result = await getXauMarketSnapshot(fetcherFor(stale, freshIntraday), now);
  assert.equal(result.available, false);
  assert.equal(result.status, "stale");
  assert.equal(result.signal, "NO_TRADE");
});

test("old response timestamp is rejected even if the source says fresh", async () => {
  const old = { ...freshSpot, updated_at: "2026-12-09T11:50:00.000Z" };
  const result = await getXauMarketSnapshot(fetcherFor(old, freshIntraday), now);
  assert.equal(result.available, false);
});

test("missing intraday coverage does not claim timeframe readiness", async () => {
  const short = { ...freshIntraday, coverage_seconds: 600, points: freshIntraday.points.slice(0, 2) };
  const result = await getXauMarketSnapshot(fetcherFor(freshSpot, short), now);
  assert.equal(result.available, true);
  assert.equal(result.intraday.available, false);
  assert.equal(result.signal, "NO_TRADE");
});

test("old last intraday sample is not treated as current timeframe coverage", async () => {
  const oldPoints = freshIntraday.points.map(point => ({ ...point, t: point.t - 3600 }));
  const staleSeries = { ...freshIntraday, points: oldPoints };
  const result = await getXauMarketSnapshot(fetcherFor(freshSpot, staleSeries), now);
  assert.equal(result.available, true);
  assert.equal(result.intraday.available, false);
});

test("network failure returns an honest unavailable state", async () => {
  const result = await getXauMarketSnapshot(async () => { throw new Error("offline"); }, now);
  assert.equal(result.available, false);
  assert.equal(result.status, "unavailable");
  assert.equal(result.signal, "NO_TRADE");
});
