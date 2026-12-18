package com.myearning.ai

/**
 * Validates the fixed long-form narration target used by the Worker.
 * Duration is automatic; actual synthesized audio is independently gated to 5–10 minutes.
 */
object LongVideoScriptValidator {
    const val MIN_WORDS = 1200
    const val MAX_WORDS = 1400
    const val TARGET_WORDS = 1300

    fun wordCount(parts: List<String>): Int =
        parts.joinToString("\n\n").trim().split(Regex("\\s+")).count { it.isNotBlank() }

    fun validate(parts: List<String>, targetDurationMs: Long): Int {
        require(targetDurationMs in 300_000L..600_000L) { "Long video must be 5–10 minutes." }
        val words = wordCount(parts)
        require(words in MIN_WORDS..MAX_WORDS) {
            "Scene narration contains $words words; expected $MIN_WORDS–$MAX_WORDS words for automatic 5–10 minute narration."
        }
        return words
    }
}
