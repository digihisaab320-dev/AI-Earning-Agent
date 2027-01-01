package com.myearning.ai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TradingHeartbeatFreshnessTest {
    private val now = 1_798_000_000_000L

    private fun iso(offsetMillis: Long) =
        java.time.Instant.ofEpochMilli(now + offsetMillis).toString()

    @Test fun heartbeatWithinNinetySecondsIsFresh() {
        assertTrue(isTradingHeartbeatFresh(iso(-90_000L), now))
        assertTrue(isTradingHeartbeatFresh(iso(-30_000L), now))
    }

    @Test fun heartbeatOlderThanNinetySecondsIsStale() {
        assertFalse(isTradingHeartbeatFresh(iso(-90_001L), now))
    }

    @Test fun smallFutureClockSkewIsAcceptedButLargeFutureTimeIsRejected() {
        assertTrue(isTradingHeartbeatFresh(iso(60_000L), now))
        assertFalse(isTradingHeartbeatFresh(iso(60_001L), now))
    }

    @Test fun missingOrMalformedHeartbeatIsNeverFresh() {
        assertFalse(isTradingHeartbeatFresh(null, now))
        assertFalse(isTradingHeartbeatFresh("", now))
        assertFalse(isTradingHeartbeatFresh("not-a-timestamp", now))
    }
}
