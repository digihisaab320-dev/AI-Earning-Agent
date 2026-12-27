package com.myearning.ai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TradingSessionExpiryTest {
    private val now = 1_798_000_000_000L

    @Test fun activeSessionStillRequiresRemoteRevocation() {
        val expiresAt = java.time.Instant.ofEpochMilli(now + 60_000L).toString()
        assertFalse(isTradingSessionExpired(expiresAt, now))
    }

    @Test fun sessionAtExpiryBoundaryIsExpired() {
        val expiresAt = java.time.Instant.ofEpochMilli(now).toString()
        assertTrue(isTradingSessionExpired(expiresAt, now))
    }

    @Test fun sessionPastExpiryIsExpired() {
        val expiresAt = java.time.Instant.ofEpochMilli(now - 1L).toString()
        assertTrue(isTradingSessionExpired(expiresAt, now))
    }

    @Test fun malformedOrMissingExpiryIsNotAssumedExpired() {
        assertFalse(isTradingSessionExpired("not-a-date", now))
        assertFalse(isTradingSessionExpired("", now))
    }
}
