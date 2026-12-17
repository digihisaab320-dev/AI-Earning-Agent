package com.myearning.ai

import android.graphics.Matrix
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.MatrixTransformation
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Smooth Ken Burns camera movement for an original illustrated scene.
 * This adds motion to the authored artwork without importing unlicensed footage.
 */
@UnstableApi
internal object CinematicMotionEffect {
    fun create(durationMs: Long, sceneIndex: Int): MatrixTransformation {
        require(durationMs > 0L) { "Scene duration must be positive." }
        return MatrixTransformation { presentationTimeUs ->
            val durationUs = durationMs * 1_000L
            val progress = (presentationTimeUs.toDouble() / durationUs.toDouble()).coerceIn(0.0, 1.0)
            val eased = (1.0 - cos(progress * PI)) / 2.0
            val scale = (1.035 + 0.075 * eased).toFloat()
            val direction = if (sceneIndex % 2 == 0) 1.0 else -1.0
            val horizontal = (direction * 0.025 * sin(progress * PI)).toFloat()
            val vertical = (((sceneIndex % 3) - 1) * 0.018 * sin(progress * PI)).toFloat()
            Matrix().apply {
                setScale(scale, scale, 0.5f, 0.5f)
                postTranslate(horizontal, vertical)
            }
        }
    }
}
