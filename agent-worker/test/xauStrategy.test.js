import test from "node:test";
import assert from "node:assert/strict";
import { evaluateXauSignal, XAU_STRATEGY_SPEC } from "../src/xauStrategy.js";

test("strategy is dual-style and never enforces a weekly trade quota", () => {
  assert.deepEqual(XAU_STRATEGY_SPEC.styles, ["scalping", "intraday"]);
  assert.equal(XAU_STRATEGY_SPEC.minimumScore, 80);
  assert.match(XAU_STRATEGY_SPEC.weeklySetupCount, /never force/);
});

test("missing verified broker quote always returns NO_TRADE", () => {
  const result = evaluateXauSignal({
    scalping: { triggerBars: [], h1Bars: [], h4Bars: [] },
    intraday: { triggerBars: [], h1Bars: [], h4Bars: [] },
    quote: null, news: null
  });
  assert.equal(result.signal, "NO_TRADE");
  assert.equal(result.setupId, null);
});

test("indicative quote cannot pass broker verification", () => {
  const bars = Array.from({ length: 240 }, (_, i) => ({
    t: Date.parse("2026-12-09T00:00:00.000Z") + i * 300000,
    open: 4200 + i * 0.02, high: 4201 + i * 0.02,
    low: 4199 + i * 0.02, close: 4200.5 + i * 0.02, volume: 100 + i
  }));
  const result = evaluateXauSignal({
    scalping: { triggerBars: bars, h1Bars: bars, h4Bars: bars },
    intraday: { triggerBars: bars, h1Bars: bars, h4Bars: bars },
    quote: { verified: false, bid: 4204, ask: 4204.2, asOf: "2026-12-09T12:00:00.000Z" },
    news: { clear: true, checkedAt: "2026-12-09T12:00:00.000Z" },
    nowMs: Date.parse("2026-12-09T12:00:00.000Z")
  });
  assert.equal(result.signal, "NO_TRADE");
});

test("missing volume prevents VWAP and therefore prevents signal", () => {
  const bars = Array.from({ length: 240 }, (_, i) => ({
    t: Date.parse("2026-12-09T00:00:00.000Z") + i * 300000,
    open: 4200, high: 4201, low: 4199, close: 4200.5
  }));
  const result = evaluateXauSignal({
    scalping: { triggerBars: bars, h1Bars: bars, h4Bars: bars },
    quote: { verified: true, bid: 4200, ask: 4200.1, asOf: "2026-12-09T12:00:00.000Z" },
    news: { clear: true, checkedAt: "2026-12-09T12:00:00.000Z" },
    nowMs: Date.parse("2026-12-09T12:00:00.000Z")
  });
  assert.equal(result.signal, "NO_TRADE");
});
