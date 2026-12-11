import test from "node:test";
import assert from "node:assert/strict";
import { evaluateTokyoM5Research } from "../src/xauTokyoStrategy.js";

const sessionDate = "2026-12-10"; // Thursday in Asia/Tokyo
const now = Date.parse("2026-12-10T04:00:00.000Z");
const midnight = Date.parse(sessionDate + "T00:00:00.000Z");
const rangeStart = midnight - 30 * 60 * 1000;
function candle(t, open = 4200, high = 4205, low = 4195, close = 4200) {
  return { t, open, high, low, close, volume: 100 };
}
function baseBars() {
  return Array.from({ length: 12 }, (_, i) => candle(rangeStart + i * 300000));
}

test("Candidate B builds exact 12-candle Tokyo range and reports no breakout as NO_TRADE", () => {
  const result = evaluateTokyoM5Research(baseBars(), now);
  assert.equal(result.strategy, "TOKYO_M5_CANDIDATE_B");
  assert.equal(result.status, "no_breakout");
  assert.equal(result.range.candleCount, 12);
  assert.equal(result.range.high, 4205);
  assert.equal(result.range.low, 4195);
  assert.equal(result.range.widthUsd, 10);
  assert.equal(result.signal, "NO_TRADE");
  assert.equal(result.canNotify, false);
  assert.equal(result.tradable, false);
});

test("requires every one of the 12 range candles", () => {
  const bars = baseBars().filter((_, index) => index !== 4);
  const result = evaluateTokyoM5Research(bars, now);
  assert.equal(result.status, "range_data_incomplete");
  assert.equal(result.requiredRangeCandles, 12);
  assert.equal(result.signal, "NO_TRADE");
});

test("does not evaluate a range before the first 30 minutes after Tokyo open are complete", () => {
  const result = evaluateTokyoM5Research(baseBars(), Date.parse("2026-12-10T00:20:00.000Z"));
  assert.equal(result.status, "range_not_complete");
  assert.equal(result.signal, "NO_TRADE");
});

test("skips Wednesday and Friday using the Tokyo session weekday", () => {
  for (const date of ["2026-12-09", "2026-12-11"]) {
    const result = evaluateTokyoM5Research([], Date.parse(date + "T04:00:00.000Z"));
    assert.equal(result.status, "weekday_filtered");
    assert.equal(result.signal, "NO_TRADE");
    assert.equal(result.canNotify, false);
  }
});

test("skips ranges narrower than $4.00", () => {
  const bars = Array.from({ length: 12 }, (_, i) => candle(rangeStart + i * 300000, 4200, 4201.5, 4199.5, 4200));
  bars.push(candle(midnight + 30 * 60000, 4200, 4203, 4199, 4202));
  bars.push(candle(midnight + 35 * 60000, 4202, 4204, 4201, 4203));
  const result = evaluateTokyoM5Research(bars, now);
  assert.equal(result.status, "range_too_narrow");
  assert.equal(result.range.widthUsd, 2);
  assert.equal(result.signal, "NO_TRADE");
});


test("ignores wick-only excursions when the candle closes back inside the range", () => {
  const bars = [
    ...baseBars(),
    candle(midnight + 30 * 60000, 4200, 4208, 4199, 4204),
    candle(midnight + 35 * 60000, 4204, 4206, 4202, 4205)
  ];
  const result = evaluateTokyoM5Research(bars, now);
  assert.equal(result.status, "no_breakout");
  assert.equal(result.candidate, null);
  assert.equal(result.signal, "NO_TRADE");
});

test("accepts a range exactly $4.00 wide", () => {
  const bars = Array.from({ length: 12 }, (_, i) => candle(rangeStart + i * 300000, 4200, 4202, 4198, 4200));
  const result = evaluateTokyoM5Research(bars, now);
  assert.equal(result.range.widthUsd, 4);
  assert.equal(result.status, "no_breakout");
});

test("detects first close breakout only and calculates opposite-boundary stop with 1:2 target", () => {
  const bars = [
    ...baseBars(),
    candle(midnight + 30 * 60000, 4200, 4207, 4199, 4206),
    candle(midnight + 35 * 60000, 4207, 4210, 4206, 4208),
    candle(midnight + 40 * 60000, 4210, 4220, 4209, 4219)
  ];
  const result = evaluateTokyoM5Research(bars, now);
  assert.equal(result.status, "historical_candidate_blocked");
  assert.equal(result.candidate.direction, "BUY");
  assert.equal(result.candidate.entry, 4207);
  assert.equal(result.candidate.stopLoss, 4195);
  assert.equal(result.candidate.takeProfit, 4231);
  assert.equal(result.candidate.riskReward, "1:2");
  assert.equal(result.signal, "NO_TRADE");
  assert.equal(result.canNotify, false);
});

test("handles SELL breakout using range high as stop", () => {
  const bars = [
    ...baseBars(),
    candle(midnight + 30 * 60000, 4200, 4201, 4193, 4194),
    candle(midnight + 35 * 60000, 4193, 4194, 4190, 4191)
  ];
  const result = evaluateTokyoM5Research(bars, now);
  assert.equal(result.candidate.direction, "SELL");
  assert.equal(result.candidate.entry, 4193);
  assert.equal(result.candidate.stopLoss, 4205);
  assert.equal(result.candidate.takeProfit, 4169);
});

test("uses Tokyo calendar date, not UTC date, when Japan has crossed midnight", () => {
  const tokyoNextDay = Date.parse("2026-12-08T23:00:00.000Z");
  const result = evaluateTokyoM5Research([], tokyoNextDay);
  assert.equal(result.sessionRangeUtc.start, "2026-12-08T23:30:00.000Z");
  assert.equal(result.sessionRangeUtc.end, "2026-12-09T00:30:00.000Z");
});
