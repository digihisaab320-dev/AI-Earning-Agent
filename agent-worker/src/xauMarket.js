const SPOT_URL = "https://xaus.com/api/v1/spot?compact=1";
const INTRADAY_URL = "https://xaus.com/api/v1/intraday?symbol=xau&hours=48";

function strategyReadiness() {
  return {
    mode: "scalping_and_intraday",
    status: "blocked_until_verified_broker_ohlcv",
    signal: "NO_TRADE",
    minimumScore: 80,
    weeklySetupTarget: 4,
    weeklyTargetIsMandatory: false,
    maxSelectedSetupsPerDay: 1,
    indicators: ["EMA 20/50/200", "Session VWAP", "Anchored VWAP context", "RSI 14", "ATR 14", "ADX 14", "Price action", "Market structure"],
    requiredBeforeSignal: ["verified broker OHLCV with volume", "fresh verified bid/ask", "fresh high-impact USD news check", "confirmed entry candle", "valid stop-loss and 1:2 risk/reward"],
    reason: "The current XAUS feed is indicative sampled spot data without broker OHLCV volume or a tradable Exness bid/ask quote. It cannot produce a live BUY/SELL signal."
  };
}

function ageSeconds(timestamp, nowMs) {
  const value = Date.parse(String(timestamp || ""));
  return Number.isFinite(value) ? (nowMs - value) / 1000 : Infinity;
}

/**
 * Read-only indicative market context. Never turns an indicative spot feed into a broker quote
 * or a BUY/SELL recommendation. Stale/missing observations are suppressed.
 */
export async function getXauMarketSnapshot(fetcher = fetch, nowMs = Date.now()) {
  let spotResponse, intradayResponse;
  try {
    [spotResponse, intradayResponse] = await Promise.all([
      fetcher(SPOT_URL, { headers: { accept: "application/json" }, cf: { cacheTtl: 60, cacheEverything: true } }),
      fetcher(INTRADAY_URL, { headers: { accept: "application/json" }, cf: { cacheTtl: 300, cacheEverything: true } })
    ]);
  } catch {
    return {
      available: false, status: "unavailable", source: "XAUS", strategyReadiness: strategyReadiness(),
      signal: "NO_TRADE", signalReason: "Market-data service could not be reached. No quote or setup is available."
    };
  }

  let spot = null, intraday = null;
  try { if (spotResponse?.ok) spot = await spotResponse.json(); } catch {}
  try { if (intradayResponse?.ok) intraday = await intradayResponse.json(); } catch {}

  const state = spot?.data_state || {};
  const quoteTimestamp = spot?.price_as_of || state.as_of || "";
  const responseAge = ageSeconds(spot?.updated_at, nowMs);
  const quoteAge = ageSeconds(quoteTimestamp, nowMs);
  const stateAge = Number(state.age_seconds);
  const price = Number(spot?.spot_usd_oz);
  const fresh = Boolean(spotResponse?.ok) &&
    state.status === "fresh" &&
    Number.isFinite(price) && price > 0 &&
    Number.isFinite(responseAge) && responseAge >= -60 && responseAge <= 180 &&
    Number.isFinite(quoteAge) && quoteAge >= -60 && quoteAge <= 180 &&
    (!Number.isFinite(stateAge) || stateAge <= 180);

  const intradayState = intraday?.data_state || {};
  const points = Array.isArray(intraday?.points)
    ? intraday.points
      .filter(point => Number.isFinite(Number(point?.t)) && Number.isFinite(Number(point?.p)) && Number(point.p) > 0)
      .sort((a, b) => Number(a.t) - Number(b.t))
      .slice(-576)
    : [];
  const coverageSeconds = Number(intraday?.coverage_seconds || 0);
  const observedSpan = points.length > 1 ? Number(points[points.length - 1].t) - Number(points[0].t) : 0;
  const latestPointAge = points.length ? (nowMs / 1000) - Number(points[points.length - 1].t) : Infinity;
  const intradayReady = Boolean(intradayResponse?.ok) &&
    intradayState.status === "fresh" &&
    Number.isFinite(latestPointAge) && latestPointAge >= -60 && latestPointAge <= 600 &&
    coverageSeconds >= 4 * 60 * 60 && observedSpan >= 3.5 * 60 * 60 && points.length >= 24;

  if (!fresh) {
    return {
      available: false, status: state.status === "stale" ? "stale" : "unavailable",
      source: "XAUS", strategyReadiness: strategyReadiness(), quoteAsOf: quoteTimestamp || null,
      signal: "NO_TRADE",
      signalReason: "No sufficiently fresh, validated XAU/USD spot quote is available. Refresh later; do not use a stale price."
    };
  }

  return {
    available: true, status: "fresh", source: "XAUS", strategyReadiness: strategyReadiness(),
    spotUsdPerTroyOunce: price, quoteAsOf: quoteTimestamp,
    updatedAt: spot.updated_at, spotAgeSeconds: Math.max(0, Math.round(quoteAge)),
    intraday: {
      available: intradayReady, status: intradayReady ? "fresh" : (intradayState.status || "unavailable"),
      sampleIntervalMinutes: 2, count: points.length,
      coverageSeconds: Number.isFinite(coverageSeconds) ? coverageSeconds : 0,
      points: points.map(point => ({ t: Number(point.t), p: Number(point.p) }))
    },
    signal: "NO_TRADE",
    signalReason: "This is indicative mid-market data, not an Exness tradable bid/ask quote. A validated strategy, broker-spread check and realistic backtest are still required before any setup can be shown."
  };
}
