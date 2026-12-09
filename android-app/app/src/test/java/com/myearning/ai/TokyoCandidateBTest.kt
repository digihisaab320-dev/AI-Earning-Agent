package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneOffset

class TokyoCandidateBTest {
    private val sessionDate = LocalDate.parse("2026-12-10") // Thursday
    private val sessionOpen = sessionDate.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
    private val rangeStart = sessionOpen - 30 * 60 * 1000L
    private val now = sessionOpen + 4 * 60 * 60 * 1000L

    private fun bar(t: Long, open: Double = 4200.0, high: Double = 4205.0, low: Double = 4195.0, close: Double = 4200.0) =
        TokyoM5Bar(t, open, high, low, close)

    private fun baseBars() = (0 until 12).map { bar(rangeStart + it * 300000L) }

    @Test fun skipsWednesdayAndFriday() {
        for (date in listOf("2026-12-09", "2026-12-11")) {
            val dateNow = LocalDate.parse(date).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() + 4 * 60 * 60 * 1000L
            val result = evaluateTokyoCandidateB(emptyList(), dateNow)
            assertEquals("weekday_filtered", result.status)
            assertEquals("NO_TRADE", result.signal)
            assertFalse(result.canNotify)
        }
    }

    @Test fun requiresAllTwelveRangeCandles() {
        val result = evaluateTokyoCandidateB(baseBars().filterIndexed { index, _ -> index != 5 }, now)
        assertEquals("range_data_incomplete", result.status)
    }

    @Test fun rejectsRangeNarrowerThanFourDollars() {
        val narrow = (0 until 12).map { bar(rangeStart + it * 300000L, 4200.0, 4201.5, 4199.5, 4200.0) }
        val result = evaluateTokyoCandidateB(narrow, now)
        assertEquals("range_too_narrow", result.status)
        assertEquals(2.0, result.rangeWidthUsd!!, 0.000001)
    }

    @Test fun acceptsExactlyFourDollarRangeAndIgnoresWickOnlyBreakout() {
        val range = (0 until 12).map { bar(rangeStart + it * 300000L, 4200.0, 4202.0, 4198.0, 4200.0) }
        val bars = range + listOf(
            bar(sessionOpen + 30 * 60000L, 4200.0, 4208.0, 4199.0, 4201.0),
            bar(sessionOpen + 35 * 60000L, 4201.0, 4203.0, 4199.0, 4200.0)
        )
        val result = evaluateTokyoCandidateB(bars, now)
        assertEquals("no_breakout", result.status)
        assertEquals(4.0, result.rangeWidthUsd!!, 0.000001)
        assertNull(result.candidate)
    }

    @Test fun firstCloseBreakoutUsesNextOpenOppositeStopAndTwoRTarget() {
        val bars = baseBars() + listOf(
            bar(sessionOpen + 30 * 60000L, 4200.0, 4207.0, 4199.0, 4206.0),
            bar(sessionOpen + 35 * 60000L, 4207.0, 4210.0, 4206.0, 4208.0),
            bar(sessionOpen + 40 * 60000L, 4210.0, 4220.0, 4209.0, 4219.0)
        )
        val result = evaluateTokyoCandidateB(bars, now)
        assertEquals("historical_candidate_blocked", result.status)
        assertEquals("BUY", result.candidate!!.direction)
        assertEquals(4207.0, result.candidate.entry, 0.000001)
        assertEquals(4195.0, result.candidate.stopLoss, 0.000001)
        assertEquals(4231.0, result.candidate.takeProfit, 0.000001)
        assertEquals("NO_TRADE", result.signal)
        assertFalse(result.canNotify)
        assertFalse(result.tradable)
    }
}
