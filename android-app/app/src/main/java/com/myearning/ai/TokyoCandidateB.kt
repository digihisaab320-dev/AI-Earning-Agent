package com.myearning.ai

import org.json.JSONArray
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

data class TokyoM5Bar(
    val timeMs: Long,
    val open: Double,
    val high: Double,
    val low: Double,
    val close: Double
)

data class TokyoCandidate(
    val direction: String,
    val entry: Double,
    val stopLoss: Double,
    val takeProfit: Double,
    val breakoutCloseTimeMs: Long,
    val entryBarTimeMs: Long
)

data class TokyoCandidateBResult(
    val status: String,
    val reason: String,
    val rangeStartUtcMs: Long,
    val rangeEndUtcMs: Long,
    val rangeHigh: Double? = null,
    val rangeLow: Double? = null,
    val rangeWidthUsd: Double? = null,
    val candidate: TokyoCandidate? = null,
    val signal: String = "NO_TRADE",
    val canNotify: Boolean = false,
    val tradable: Boolean = false
)

private const val FIVE_MINUTES_MS = 5 * 60 * 1000L
private const val MIN_RANGE_WIDTH_USD = 4.00
private val TOKYO_ZONE: ZoneId = ZoneId.of("Asia/Tokyo")

fun parseTokyoM5Bars(array: JSONArray?): List<TokyoM5Bar> {
    if (array == null) return emptyList()
    return (0 until array.length()).mapNotNull { index ->
        val item = array.optJSONObject(index) ?: return@mapNotNull null
        val time = item.optLong("t", Long.MIN_VALUE)
        val open = item.optDouble("open", Double.NaN)
        val high = item.optDouble("high", Double.NaN)
        val low = item.optDouble("low", Double.NaN)
        val close = item.optDouble("close", Double.NaN)
        if (time == Long.MIN_VALUE || listOf(open, high, low, close).any { !it.isFinite() || it <= 0.0 }) return@mapNotNull null
        if (high < low || open !in low..high || close !in low..high) return@mapNotNull null
        TokyoM5Bar(time, open, high, low, close)
    }.sortedBy { it.timeMs }
}

/**
 * Locked Candidate B rules. This is research-only: third-party completed OHLC
 * is not verified Exness bid/ask and must never create a tradable signal.
 */
fun evaluateTokyoCandidateB(bars: List<TokyoM5Bar>, nowMs: Long): TokyoCandidateBResult {
    val sessionDate = Instant.ofEpochMilli(nowMs).atZone(TOKYO_ZONE).toLocalDate()
    val sessionOpenUtc = sessionDate.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
    val rangeStart = sessionOpenUtc - 30 * 60 * 1000L
    val rangeEnd = sessionOpenUtc + 30 * 60 * 1000L
    fun noTrade(
        status: String,
        reason: String,
        high: Double? = null,
        low: Double? = null,
        width: Double? = null,
        candidate: TokyoCandidate? = null
    ): TokyoCandidateBResult = TokyoCandidateBResult(status, reason, rangeStart, rangeEnd, high, low, width, candidate)

    if (sessionDate.dayOfWeek == java.time.DayOfWeek.WEDNESDAY ||
        sessionDate.dayOfWeek == java.time.DayOfWeek.FRIDAY) {
        return noTrade("weekday_filtered", "Candidate B skips Wednesday and Friday (Tokyo session date).")
    }
    if (nowMs < rangeEnd) {
        return noTrade("range_not_complete", "Tokyo range KSA 02:30–03:30 is not complete yet.")
    }

    val validBars = bars.filter {
        it.timeMs >= 0 && listOf(it.open, it.high, it.low, it.close).all { value -> value.isFinite() && value > 0.0 } &&
            it.high >= it.low && it.open in it.low..it.high && it.close in it.low..it.high
    }.distinctBy { it.timeMs }.sortedBy { it.timeMs }
    val byTime = validBars.associateBy { it.timeMs }
    val expectedRangeTimes = (0 until 12).map { rangeStart + it * FIVE_MINUTES_MS }
    val rangeBars = expectedRangeTimes.mapNotNull { byTime[it] }
    if (rangeBars.size != 12) {
        return noTrade("range_data_incomplete", "All 12 completed M5 candles are required for the Tokyo range.")
    }

    val rangeHigh = rangeBars.maxOf { it.high }
    val rangeLow = rangeBars.minOf { it.low }
    val rangeWidth = rangeHigh - rangeLow
    if (rangeWidth + 1e-9 < MIN_RANGE_WIDTH_USD) {
        return noTrade("range_too_narrow", "Candidate B requires a range width of at least $4.00.", rangeHigh, rangeLow, rangeWidth)
    }

    val breakout = validBars.firstOrNull {
        it.timeMs >= rangeEnd && it.timeMs < sessionOpenUtc + 24 * 60 * 60 * 1000L &&
            (it.close > rangeHigh || it.close < rangeLow)
    } ?: return noTrade("no_breakout", "No M5 candle has closed outside the Tokyo range.", rangeHigh, rangeLow, rangeWidth)

    val direction = if (breakout.close > rangeHigh) "BUY" else "SELL"
    val nextBar = byTime[breakout.timeMs + FIVE_MINUTES_MS]
        ?: return noTrade("waiting_for_next_bar", "Breakout found; waiting for the next M5 candle open.", rangeHigh, rangeLow, rangeWidth)
    val entry = nextBar.open
    val stop = if (direction == "BUY") rangeLow else rangeHigh
    val risk = if (direction == "BUY") entry - stop else stop - entry
    if (!risk.isFinite() || risk <= 0.0) {
        return noTrade("invalid_risk", "Next-candle entry does not produce positive risk.", rangeHigh, rangeLow, rangeWidth)
    }
    val target = if (direction == "BUY") entry + 2 * risk else entry - 2 * risk
    val candidate = TokyoCandidate(direction, entry, stop, target, breakout.timeMs + FIVE_MINUTES_MS, nextBar.timeMs)
    return noTrade(
        "historical_candidate_blocked",
        "Candidate B historical setup detected. Research only: third-party completed candles are not verified Exness bid/ask and cannot support timely live entry.",
        rangeHigh, rangeLow, rangeWidth, candidate
    )
}
