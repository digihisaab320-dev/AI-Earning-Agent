package com.myearning.ai

import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import java.util.Locale

/** Selects the best-quality already-installed voice; prefers offline voices. */
internal object NarrationVoiceQuality {
    data class Selection(val voice: Voice?, val description: String)

    fun select(engine: TextToSpeech, requested: Locale): Selection {
        val available = engine.voices.orEmpty().filter {
            it.locale.language.equals(requested.language, ignoreCase = true)
        }
        if (available.isEmpty()) return Selection(null, "device default voice")
        val offline = available.filterNot { it.isNetworkConnectionRequired }
        val pool = offline.ifEmpty { available }
        val chosen = pool.sortedWith(
            compareByDescending<Voice> { it.locale == requested }
                .thenByDescending { it.quality }
                .thenBy { it.latency }
                .thenBy { it.name }
        ).firstOrNull()
        if (chosen != null) engine.setVoice(chosen)
        val quality = when {
            chosen == null -> "device default voice"
            chosen.quality >= Voice.QUALITY_VERY_HIGH -> "very-high quality installed voice"
            chosen.quality >= Voice.QUALITY_HIGH -> "high quality installed voice"
            else -> "best available installed voice"
        }
        return Selection(chosen, quality)
    }
}
