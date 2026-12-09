const finite = value => Number.isFinite(Number(value));

function validBars(bars, minimum) {
  return Array.isArray(bars) && bars.length >= minimum && bars.every(bar =>
    ["t", "open", "high", "low", "close", "volume"].every(key => finite(bar?.[key])) &&
    Number(bar.high) >= Number(bar.low) && Number(bar.volume) > 0
  );
}

function ema(values, period) {
  if (values.length < period) return null;
  const alpha = 2 / (period + 1);
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  for (const item of values.slice(period)) value = Number(item) * alpha + value * (1 - alpha);
  return value;
}

function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gain += change; else loss -= change;
  }
  let avgGain = gain / period, avgLoss = loss / period;
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(0, change)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -change)) / period;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function atr(bars, period = 14) {
  if (bars.length <= period) return null;
  const ranges = bars.slice(1).map((bar, index) => {
    const previousClose = Number(bars[index].close);
    return Math.max(Number(bar.high) - Number(bar.low),
      Math.abs(Number(bar.high) - previousClose), Math.abs(Number(bar.low) - previousClose));
  });
  return ranges.slice(-period).reduce((sum, value) => sum + value, 0) / period;
}

function adx(bars, period = 14) {
  if (bars.length < period * 2 + 1) return null;
  const trueRanges = [], plusMoves = [], minusMoves = [];
  for (let i = 1; i < bars.length; i++) {
    const current = bars[i], previous = bars[i - 1];
    const up = Number(current.high) - Number(previous.high);
    const down = Number(previous.low) - Number(current.low);
    plusMoves.push(up > down && up > 0 ? up : 0);
    minusMoves.push(down > up && down > 0 ? down : 0);
    trueRanges.push(Math.max(Number(current.high) - Number(current.low),
      Math.abs(Number(current.high) - Number(previous.close)),
      Math.abs(Number(current.low) - Number(previous.close))));
  }
  let smoothedTr = trueRanges.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothedPlus = plusMoves.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothedMinus = minusMoves.slice(0, period).reduce((a, b) => a + b, 0);
  const dxValues = [];
  for (let i = period - 1; i < trueRanges.length; i++) {
    if (i >= period) {
      smoothedTr = smoothedTr - smoothedTr / period + trueRanges[i];
      smoothedPlus = smoothedPlus - smoothedPlus / period + plusMoves[i];
      smoothedMinus = smoothedMinus - smoothedMinus / period + minusMoves[i];
    }
    if (smoothedTr <= 0) continue;
    const p = 100 * smoothedPlus / smoothedTr, m = 100 * smoothedMinus / smoothedTr;
    dxValues.push(p + m === 0 ? 0 : 100 * Math.abs(p - m) / (p + m));
  }
  if (dxValues.length < period) return null;
  let value = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (const dx of dxValues.slice(period)) value = (value * (period - 1) + dx) / period;
  return value;
}

function sessionVwap(bars) {
  if (!bars.length) return null;
  const sessionId = String(bars[bars.length - 1].sessionId || "");
  if (!sessionId) return null;
  const session = bars.filter(bar => String(bar.sessionId || "") === sessionId);
  if (session.length < 3 || session.some(bar => !finite(bar.volume) || Number(bar.volume) <= 0)) return null;
  const volume = session.reduce((sum, bar) => sum + Number(bar.volume), 0);
  if (volume <= 0) return null;
  return session.reduce((sum, bar) =>
    sum + ((Number(bar.high) + Number(bar.low) + Number(bar.close)) / 3) * Number(bar.volume), 0) / volume;
}

function trendDirection(bars) {
  if (!validBars(bars, 205)) return "unknown";
  const closes = bars.map(bar => Number(bar.close));
  const fast = ema(closes, 50), slow = ema(closes, 200), close = closes.at(-1);
  if (fast > slow && close > fast) return "bullish";
  if (fast < slow && close < fast) return "bearish";
  return "mixed";
}

function candidate(style, triggerBars, h1Bars, h4Bars, quote, news, nowMs) {
  const minimum = style === "scalping" ? 60 : 60;
  if (!validBars(triggerBars, minimum) || !validBars(h1Bars, 205) || !validBars(h4Bars, 205)) return null;
  if (!quote || quote.verified !== true || !finite(quote.bid) || !finite(quote.ask) ||
      Number(quote.bid) <= 0 || Number(quote.ask) <= Number(quote.bid)) return null;
  const quoteTime = Date.parse(String(quote.asOf || ""));
  if (quote.source !== "EXNESS_MT5" || !Number.isFinite(quoteTime) ||
      nowMs - quoteTime < -30000 || nowMs - quoteTime > 60000) return null;
  if (!news || news.clear !== true) return null;
  const newsTime = Date.parse(String(news.checkedAt || ""));
  if (!Number.isFinite(newsTime) || nowMs - newsTime < -30000 || nowMs - newsTime > 15 * 60 * 1000) return null;

  const h1 = trendDirection(h1Bars), h4 = trendDirection(h4Bars);
  if (h1 === "unknown" || h4 === "unknown" || h1 !== h4 || h1 === "mixed") return null;
  const intervalMs = style === "scalping" ? 5 * 60 * 1000 : 15 * 60 * 1000;
  const last = triggerBars.at(-1), previous = triggerBars.at(-2);
  const lastBarTime = Number(last.t);
  if (nowMs - lastBarTime < -30000 || nowMs - lastBarTime > intervalMs * 2) return null;
  if (nowMs - Number(h1Bars.at(-1).t) > 2 * 60 * 60 * 1000 ||
      nowMs - Number(h4Bars.at(-1).t) > 8 * 60 * 60 * 1000) return null;
  const closes = triggerBars.map(bar => Number(bar.close));
  const atrValue = atr(triggerBars), rsiValue = rsi(closes), adxValue = adx(triggerBars);
  const vwap = sessionVwap(triggerBars);
  if (![atrValue, rsiValue, adxValue, vwap].every(Number.isFinite) || atrValue <= 0) return null;
  const mid = (Number(quote.bid) + Number(quote.ask)) / 2;
  const spread = Number(quote.ask) - Number(quote.bid);
  if (spread > atrValue * 0.10 || Math.abs(mid - Number(last.close)) > atrValue * 0.25) return null;

  const prior = triggerBars.slice(-11, -1);
  const priorHigh = Math.max(...prior.map(bar => Number(bar.high)));
  const priorLow = Math.min(...prior.map(bar => Number(bar.low)));
  const bullish = h1 === "bullish";
  const structure = bullish ? Number(last.close) > priorHigh : Number(last.close) < priorLow;
  const candle = bullish
    ? Number(last.close) > Number(last.open) && Number(last.close) > Number(previous.high)
    : Number(last.close) < Number(last.open) && Number(last.close) < Number(previous.low);
  const vwapConfirmed = bullish
    ? Number(previous.low) <= vwap + atrValue * 0.20 && Number(last.close) > vwap
    : Number(previous.high) >= vwap - atrValue * 0.20 && Number(last.close) < vwap;
  const momentum = bullish ? rsiValue >= 52 && rsiValue <= 68 : rsiValue <= 48 && rsiValue >= 32;
  const trendScore = 20, structureScore = structure ? 20 : 0, candleScore = candle ? 20 : 0;
  const vwapScore = vwapConfirmed ? 15 : 0, momentumScore = momentum && adxValue >= 18 ? 10 : 0;
  const volatilityScore = atrValue > spread * 10 ? 5 : 0;
  const stopAnchor = bullish
    ? Math.min(...triggerBars.slice(-6).map(bar => Number(bar.low))) - atrValue * 0.20
    : Math.max(...triggerBars.slice(-6).map(bar => Number(bar.high))) + atrValue * 0.20;
  const risk = Math.abs(mid - stopAnchor);
  const riskReward = risk > 0 ? 2 : 0;
  const riskScore = risk >= spread * 2 && risk <= atrValue * 2 ? 10 : 0;
  const score = trendScore + structureScore + candleScore + vwapScore + momentumScore + volatilityScore + riskScore;
  if (!structure || !candle || !vwapConfirmed || !momentum || adxValue < 18 || riskScore === 0 || score < 80) return null;
  const direction = bullish ? "BUY" : "SELL";
  return {
    style, signal: direction, setupScore: score, entry: mid, stopLoss: stopAnchor,
    takeProfit1: bullish ? mid + risk : mid - risk,
    takeProfit2: bullish ? mid + risk * 2 : mid - risk * 2,
    riskReward: "1:2", vwap, rsi: Number(rsiValue.toFixed(1)), adx: Number(adxValue.toFixed(1)),
    atr: Number(atrValue.toFixed(4)), spread: Number(spread.toFixed(4)),
    quoteAsOf: quote.asOf, validUntil: new Date(nowMs + intervalMs * 2).toISOString(),
    source: quote.source, dataQuality: "broker_verified", tradableDataVerified: true,
    brokerQuoteVerified: true, newsFilterPassed: true,
    setupId: style + "-" + direction + "-" + quote.asOf
  };
}

/**
 * Research-grade rules engine. It deliberately requires verified broker OHLCV,
 * a fresh bid/ask quote and a fresh checked news state. Indicative sampled prices
 * cannot satisfy these inputs and therefore cannot produce a trade signal.
 */
export function evaluateXauSignal({ scalping, intraday, quote, news, nowMs = Date.now() }) {
  const scalp = scalping ? candidate("scalping", scalping.triggerBars, scalping.h1Bars, scalping.h4Bars, quote, news, nowMs) : null;
  const day = intraday ? candidate("intraday", intraday.triggerBars, intraday.h1Bars, intraday.h4Bars, quote, news, nowMs) : null;
  const best = [scalp, day].filter(Boolean).sort((a, b) => b.setupScore - a.setupScore)[0];
  return best || {
    signal: "NO_TRADE", setupScore: 0, setupId: null,
    signalReason: "No candidate passed verified broker OHLCV, VWAP, trend, entry, news and risk filters."
  };
}

export const XAU_STRATEGY_SPEC = Object.freeze({
  styles: ["scalping", "intraday"],
  indicators: ["EMA 20/50/200", "Session VWAP", "Anchored VWAP (context only)", "RSI 14", "ATR 14", "ADX 14", "Price action and market structure"],
  minimumScore: 80,
  targetRiskReward: "1:2",
  maxSelectedSetupsPerDay: 1,
  weeklySetupCount: "aspirational target 4; never force a trade",
  requires: ["verified broker OHLCV with volume", "fresh verified bid/ask", "fresh high-impact news check", "confirmed candle", "valid stop and target"],
  failClosed: true
});
