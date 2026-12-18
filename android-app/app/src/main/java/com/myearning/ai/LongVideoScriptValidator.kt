package com.myearning.ai

import kotlin.math.ceil
import kotlin.math.floor

/**
 * Validates the exact scene voiceovers sent to Gemini TTS.
 * Bounds intentionally match agent-worker/src/index.js longVideoScriptWordBounds().
 */
object LongVideoScriptValidator {
    fun wordCount(parts: List<String>): Int =
        parts.joinToString("\n\n").trim().split(Regex("\\s+")).count { it.isNotBlank() }

    fun validate(parts: List<String>, targetDurationMs: Long): Int {
        require(targetDurationMs in 300_000L..600_000L) { "Long video must be 5–10 minutes." }
        val seconds = targetDurationMs / 1000.0
        val minimum = ceil(seconds * 2.7 - 1e-9).toInt()
        val maximum = floor(seconds * 3.2 + 1e-9).toInt()
        val words = wordCount(parts)
        require(words in minimum..maximum) {
            "Scene narration contains $words words; expected $minimum–$maximum words for a ${targetDurationMs / 60_000L}-minute video."
        }
        return words
    }
}
