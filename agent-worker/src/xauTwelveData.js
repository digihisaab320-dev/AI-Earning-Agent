import { evaluateTokyoM5Research } from "./xauTokyoStrategy.js";
const API_BASE = "https://api.twelvedata.com/time_series";
const INTERVAL_MS = 5 * 60 * 1000;
const MAX_BAR_AGE_MS = 10 * 60 * 1000;

function parseUtcTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return NaN;
  const raw = value.trim();
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)
    ? raw
    : raw.replace(" ", "T") + "Z";
  return Date.parse(normalized);
}

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function unavailable(status, reason, extra = {}) {
  return {
    available: false,
    status,
    source: "TWELVE_DATA_PERSONAL",
    dataQuality: "third_party_ohlc_unverified",
    brokerVerified: false,
    tradable: false,
    signal: "NO_TRADE",
    signalReason: reason,
    bars: [],
    ...extra
  };
}

/**
 * Personal-only, read-only XAU/USD M5 context.
 * Twelve Data OHLC is never represented as Exness MT5 broker data and this
 * adapter deliberately cannot emit BUY/SELL signals.
 */
export async function getPersonalTwelveDataSnapshot(apiKey, fetcher = fetch, nowMs = Date.now()) {
  if (typeof apiKey !== "string" || apiKey.trim().length < 10) {
    return unavailable("not_configured", "The personal Twelve Data provider is not configured.");
  }

  const url = new URL(API_BASE);
  url.searchParams.set("symbol", "XAU/USD");
  url.searchParams.set("interval", "5min");
  url.searchParams.set("outputsize", "500");
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("format", "JSON");
  url.searchParams.set("apikey", apiKey.trim());

  let response;
  try {
    response = await fetcher(url.toString(), {
      headers: { accept: "application/json" },
      cf: { cacheTtl: 60, cacheEverything: true }
    });
  } catch {
    return unavailable("unavailable", "Twelve Data could not be reached. No market setup is available.");
  }

  let payload;
  try {
    if (response?.ok) payload = await response.json();
    else return unavailable("unavailable", "Twelve Data returned an unsuccessful response.", {
      providerHttpStatus: Number(response?.status) || null
    });
  } catch {
    return unavailable("unavailable", "Twelve Data returned an unreadable response.");
  }

  if (!Array.isArray(payload?.values)) {
    const code = payload?.code === 429 || /limit|credits|quota/i.test(String(payload?.message || ""))
      ? "PROVIDER_QUOTA_OR_RATE_LIMIT"
      : "PROVIDER_DATA_UNAVAILABLE";
    return unavailable("unavailable", "Twelve Data did not return usable XAU/USD candles.", {
      providerErrorCode: code
    });
  }

  const bars = payload.values.map(value => {
    const time = parseUtcTimestamp(value?.datetime);
    const open = finitePositive(value?.open);
    const high = finitePositive(value?.high);
    const low = finitePositive(value?.low);
    const close = finitePositive(value?.close);
    const volumeValue = Number(value?.volume);
    const volume = Number.isFinite(volumeValue) && volumeValue >= 0 ? volumeValue : null;
    if (![time, open, high, low, close].every(Number.isFinite) ||
        high < low || open < low || open > high || close < low || close > high) return null;
    return {
      t: time,
      open,
      high,
      low,
      close,
      volume
    };
  }).filter(Boolean).sort((a, b) => a.t - b.t);

  // A candle is eligible for display only after its five-minute interval closed.
  const closedBars = bars.filter(bar => bar.t + INTERVAL_MS <= nowMs + 5000);
  if (!closedBars.length) {
    return unavailable("unavailable", "No completed five-minute XAU/USD candle is available.");
  }

  const latest = closedBars[closedBars.length - 1];
  const latestCloseTime = latest.t + INTERVAL_MS;
  const ageMs = nowMs - latestCloseTime;
  if (!Number.isFinite(ageMs) || ageMs < -5000 || ageMs > MAX_BAR_AGE_MS) {
    return unavailable("stale", "The latest completed Twelve Data candle is stale. No setup is available.", {
      latestCandleTime: new Date(latest.t).toISOString(),
      latestCandleCloseTime: new Date(latestCloseTime).toISOString(),
      latestCandleAgeSeconds: Math.round(ageMs / 1000)
    });
  }

  return {
    available: true,
    status: "fresh",
    source: "TWELVE_DATA_PERSONAL",
    interval: "5min",
    symbol: "XAU/USD",
    timezone: "UTC",
    retrievedAt: new Date(nowMs).toISOString(),
    latestCandleTime: new Date(latest.t).toISOString(),
    latestCandleCloseTime: new Date(latestCloseTime).toISOString(),
    latestCandleAgeSeconds: Math.max(0, Math.round(ageMs / 1000)),
    count: closedBars.length,
    bars: closedBars.slice(-300),
    tokyoResearch: evaluateTokyoM5Research(closedBars, nowMs),
    dataQuality: "third_party_ohlc_unverified",
    brokerVerified: false,
    tradable: false,
    signal: "NO_TRADE",
    signalReason: "Twelve Data is a personal third-party OHLC source, not a verified Exness MT5 feed or tradable bid/ask quote. It cannot generate a live BUY/SELL signal."
  };
}
