const FIVE_MINUTES_MS = 5 * 60 * 1000;
const TOKYO_UTC_OFFSET_MS = 9 * 60 * 60 * 1000;
const MIN_RANGE_WIDTH_USD = 4.00;
const SKIPPED_TOKYO_WEEKDAYS = new Set([3, 5]); // Wednesday, Friday (Asia/Tokyo)

/**
 * Research-only Candidate B implementation.
 * KSA range 02:30-03:30 is Tokyo 08:30-09:30 (JST).
 * A third-party completed-candle feed cannot provide a timely next-bar entry
 * or verified Exness bid/ask, so this evaluator always fails closed to NO_TRADE.
 */
export function evaluateTokyoM5Research(bars, nowMs = Date.now()) {
  const noTrade = (status, reason, extra = {}) => ({
    strategy: "TOKYO_M5_CANDIDATE_B",
    strategyName: "Tokyo M5 Candidate B",
    sessionTimezone: "Asia/Tokyo",
    sessionRangeKsa: "02:30-03:30",
    sessionRangeUtc: null,
    minimumRangeWidthUsd: MIN_RANGE_WIDTH_USD,
    skippedWeekdays: ["Wednesday", "Friday"],
    status,
    candidate: null,
    signal: "NO_TRADE",
    canNotify: false,
    tradable: false,
    researchOnly: true,
    brokerVerified: false,
    reason,
    ...extra
  });

  if (!Array.isArray(bars) || !Number.isFinite(nowMs)) {
    return noTrade("unavailable", "Valid completed M5 candles and a timestamp are required.");
  }

  const sessionDate = new Date(nowMs + TOKYO_UTC_OFFSET_MS).toISOString().slice(0, 10);
  const tokyoMidnightUtc = Date.parse(sessionDate + "T00:00:00.000Z");
  const weekday = new Date(tokyoMidnightUtc).getUTCDay();
  const rangeStart = tokyoMidnightUtc - 30 * 60 * 1000;
  const rangeEnd = tokyoMidnightUtc + 30 * 60 * 1000;
  const nextSessionStart = tokyoMidnightUtc + 24 * 60 * 60 * 1000;
  const sessionRangeUtc = {
    start: new Date(rangeStart).toISOString(),
    end: new Date(rangeEnd).toISOString()
  };

  if (SKIPPED_TOKYO_WEEKDAYS.has(weekday)) {
    return noTrade("weekday_filtered", "Candidate B skips Wednesday and Friday in the Tokyo session timezone.", {
      sessionRangeUtc,
      tokyoWeekday: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekday]
    });
  }

  const normalized = bars
    .filter(bar => bar && Number.isFinite(bar.t) &&
      [bar.open, bar.high, bar.low, bar.close].every(value => Number.isFinite(value) && value > 0) &&
      bar.high >= bar.low && bar.open >= bar.low && bar.open <= bar.high &&
      bar.close >= bar.low && bar.close <= bar.high)
    .slice()
    .sort((a, b) => a.t - b.t);

  const rangeBars = normalized.filter(bar => bar.t >= rangeStart && bar.t < rangeEnd);
  if (nowMs < rangeEnd) {
    return noTrade("range_not_complete", "Tokyo range is not complete yet.", { sessionRangeUtc });
  }

  const expectedRangeTimes = Array.from({ length: 12 }, (_, index) => rangeStart + index * FIVE_MINUTES_MS);
  const rangeTimes = new Set(rangeBars.map(bar => bar.t));
  if (expectedRangeTimes.some(time => !rangeTimes.has(time))) {
    return noTrade("range_data_incomplete", "All 12 completed M5 candles in the Tokyo 30-minute-before/30-minute-after range are required.", {
      sessionRangeUtc,
      receivedRangeCandles: rangeBars.length,
      requiredRangeCandles: 12
    });
  }

  const rangeHigh = Math.max(...rangeBars.map(bar => bar.high));
  const rangeLow = Math.min(...rangeBars.map(bar => bar.low));
  const rangeWidth = Number((rangeHigh - rangeLow).toFixed(8));
  const range = { high: rangeHigh, low: rangeLow, widthUsd: rangeWidth, candleCount: rangeBars.length };

  if (rangeWidth < MIN_RANGE_WIDTH_USD) {
    return noTrade("range_too_narrow", "Candidate B requires a Tokyo range width of at least $4.00.", {
      sessionRangeUtc, range
    });
  }

  const breakoutBars = normalized.filter(bar => bar.t >= rangeEnd && bar.t < nextSessionStart);
  // Close outside the boundary is required; wick-only excursions are ignored.
  const breakout = breakoutBars.find(bar => bar.close > rangeHigh || bar.close < rangeLow);
  if (!breakout) {
    return noTrade("no_breakout", "No completed M5 candle has closed outside the Tokyo range.", {
      sessionRangeUtc, range
    });
  }

  const direction = breakout.close > rangeHigh ? "BUY" : "SELL";
  const nextBar = normalized.find(bar => bar.t === breakout.t + FIVE_MINUTES_MS);
  if (!nextBar) {
    return noTrade("waiting_for_next_bar", "A breakout closed, but the next M5 candle open is not available in the completed-candle feed.", {
      sessionRangeUtc, range,
      observedBreakout: { direction, closeTime: new Date(breakout.t + FIVE_MINUTES_MS).toISOString() }
    });
  }

  const entry = nextBar.open;
  const stopLoss = direction === "BUY" ? rangeLow : rangeHigh;
  const risk = direction === "BUY" ? entry - stopLoss : stopLoss - entry;
  if (!Number.isFinite(risk) || risk <= 0) {
    return noTrade("invalid_risk", "The next M5 candle open does not produce positive risk against the opposite range boundary.", {
      sessionRangeUtc, range
    });
  }

  const takeProfit = direction === "BUY" ? entry + 2 * risk : entry - 2 * risk;
  return noTrade("historical_candidate_blocked", "Candidate B historical setup detected. It remains research-only: the completed-candle feed reveals the next candle open only after it has closed, and Twelve Data is not verified Exness bid/ask data.", {
    sessionRangeUtc,
    range,
    candidate: {
      direction,
      breakoutCloseTime: new Date(breakout.t + FIVE_MINUTES_MS).toISOString(),
      entryBarTime: new Date(nextBar.t).toISOString(),
      entry,
      stopLoss,
      takeProfit,
      riskReward: "1:2",
      tradesPerSessionMaximum: 1,
      rangeMinimumUsd: MIN_RANGE_WIDTH_USD,
      weekdayFilter: "Monday, Tuesday, Thursday, Saturday, Sunday"
    }
  });
}
