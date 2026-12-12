package com.myearning.ai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class XauSignalNotificationPolicyTest {
    private val now = 1_796_817_600_000L
    private fun candidate(
        signal: String = "BUY",
        score: Int = 85,
        quoteAsOf: String = "2026-12-09T12:00:00Z",
        validUntil: String = "2026-12-09T12:20:00Z",
        brokerVerified: Boolean = true,
        newsClear: Boolean = true
    ) = XauSignalAlertCandidate(
        signal, score, "scalping-BUY-setup-1", quoteAsOf, validUntil,
        true, brokerVerified, newsClear, "broker_verified"
    )

    @Test fun noTradeNeverNotifies() {
        assertFalse(isEligibleXauSignalAlert(candidate(signal = "NO_TRADE"), now))
    }

    @Test fun weakOrUnverifiedSetupNeverNotifies() {
        assertFalse(isEligibleXauSignalAlert(candidate(score = 79), now))
        assertFalse(isEligibleXauSignalAlert(candidate(brokerVerified = false), now))
        assertFalse(isEligibleXauSignalAlert(candidate(newsClear = false), now))
    }

    @Test fun staleQuoteOrExpiredSetupNeverNotifies() {
        assertFalse(isEligibleXauSignalAlert(candidate(quoteAsOf = "2026-12-09T11:55:00Z"), now))
        assertFalse(isEligibleXauSignalAlert(candidate(validUntil = "2026-12-09T11:59:00Z"), now))
    }

    @Test fun verifiedFreshSetupCanNotify() {
        assertTrue(isEligibleXauSignalAlert(candidate(), now))
    }
}
