package com.myearning.ai

import android.graphics.Matrix
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.MatrixTransformation
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Scene-aware Ken Burns camera movement for licensed photographic scenes.
 * Uses deterministic, bounded motion so exports remain reproducible and do not
 * require extra providers, network calls, or changes to the audio pipeline.
 */
@UnstableApi
internal object CinematicMotionEffect {
    internal data class MotionState(
        val scale: Float,
        val translateX: Float,
        val translateY: Float
    )

    fun create(durationMs: Long, sceneIndex: Int): MatrixTransformation {
        require(durationMs > 0L) { "Scene duration must be positive." }
        return MatrixTransformation { presentationTimeUs ->
            val progress = (presentationTimeUs.toDouble() / (durationMs * 1_000.0)).coerceIn(0.0, 1.0)
            val state = stateAt(progress, sceneIndex)
            Matrix().apply {
                setScale(state.scale, state.scale, 0.5f, 0.5f)
                postTranslate(state.translateX, state.translateY)
            }
        }
    }

    /** Pure motion curve, exposed internally so bounds and direction can be unit-tested. */
    internal fun stateAt(progress: Double, sceneIndex: Int): MotionState {
        val p = progress.coerceIn(0.0, 1.0)
        val eased = (1.0 - cos(p * PI)) / 2.0
        val wave = sin(p * PI)
        val pattern = Math.floorMod(sceneIndex, 4)
        val scale = when (pattern) {
            0 -> 1.035 + 0.125 * eased       // deliberate push-in
            1 -> 1.160 - 0.125 * eased       // slow pull-back
            2 -> 1.055 + 0.085 * eased       // diagonal drift with gentle push
            else -> 1.140 - 0.080 * eased   // reverse drift with gentle pull
        }
        val direction = if (sceneIndex % 2 == 0) 1.0 else -1.0
        val horizontal = when (pattern) {
            0 -> direction * 0.045 * wave
            1 -> -direction * 0.045 * wave
            2 -> direction * (0.018 + 0.032 * p)
            else -> -direction * (0.018 + 0.032 * p)
        }
        val vertical = when (pattern) {
            0 -> 0.012 * wave
            1 -> -0.012 * wave
            2 -> -0.035 * wave
            else -> 0.035 * wave
        }
        return MotionState(scale.toFloat(), horizontal.toFloat(), vertical.toFloat())
    }
}
