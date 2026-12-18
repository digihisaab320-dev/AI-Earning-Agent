package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CinematicMotionEffectTest {
    @Test
    fun motionStaysWithinSafeCropBounds() {
        for (scene in 0..11) {
            for (step in 0..100) {
                val state = CinematicMotionEffect.stateAt(step / 100.0, scene)
                assertTrue("scale for scene $scene", state.scale in 1.03f..1.17f)
                assertTrue("horizontal pan for scene $scene", kotlin.math.abs(state.translateX) <= 0.051f)
                assertTrue("vertical pan for scene $scene", kotlin.math.abs(state.translateY) <= 0.036f)
            }
        }
    }

    @Test
    fun motionStartsAndEndsAtStablePositions() {
        for (scene in 0..7) {
            val start = CinematicMotionEffect.stateAt(0.0, scene)
            val end = CinematicMotionEffect.stateAt(1.0, scene)
            // Push-in and pull-back presets intentionally change scale over a scene;
            // only the camera offset must return to a neutral crop-safe endpoint.
            assertTrue(start.scale in 1.03f..1.17f)
            assertTrue(end.scale in 1.03f..1.17f)
            assertEquals(0f, start.translateX, 0.0001f)
            assertEquals(0f, end.translateX, 0.0001f)
            assertEquals(0f, start.translateY, 0.0001f)
            assertEquals(0f, end.translateY, 0.0001f)
        }
    }

    @Test
    fun adjacentScenesUseDifferentCameraPatterns() {
        val first = CinematicMotionEffect.stateAt(0.5, 0)
        val second = CinematicMotionEffect.stateAt(0.5, 1)
        assertTrue(kotlin.math.abs(first.translateX - second.translateX) > 0.08f)
        assertTrue(first.translateX * second.translateX <= 0f)
    }
}
