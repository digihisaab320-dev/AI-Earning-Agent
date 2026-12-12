package com.myearning.ai

import java.time.Instant

internal data class XauSignalAlertCandidate(
    val signal: String,
    val setupScore: Int,
    val setupId: String,
    val quoteAsOf: String,
    val validUntil: String,
    val tradableDataVerified: Boolean,
    val brokerQuoteVerified: Boolean,
    val newsFilterPassed: Boolean,
    val dataQuality: String
)

internal fun isEligibleXauSignalAlert(candidate: XauSignalAlertCandidate, nowMs: Long): Boolean {
    val quoteTime = try { Instant.parse(candidate.quoteAsOf).toEpochMilli() } catch (_: Exception) { 0L }
    val validUntil = try { Instant.parse(candidate.validUntil).toEpochMilli() } catch (_: Exception) { 0L }
    val quoteAge = nowMs - quoteTime
    return candidate.signal.uppercase() in setOf("BUY", "SELL") &&
        candidate.setupScore >= 80 &&
        candidate.setupId.isNotBlank() &&
        candidate.tradableDataVerified &&
        candidate.brokerQuoteVerified &&
        candidate.newsFilterPassed &&
        candidate.dataQuality == "broker_verified" &&
        quoteTime > 0L && quoteAge in -30_000..60_000 &&
        validUntil > nowMs
}
