package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.json.JSONObject

class SceneVisualRetryTest {
    @Test
    fun retriesPixabayAndOpenverseRateLimitsUsingProviderDelay() {
        assertEquals(60, sceneVisualRetryDelaySeconds("PIXABAY_RATE_LIMITED: Retry after 60 seconds"))
        assertEquals(45, sceneVisualRetryDelaySeconds("OPENVERSE_RATE_LIMITED: Retry after 45 seconds"))
    }

    @Test
    fun retriesOnlyScenesStillMissingAfterAiAndStockFallbacks() {
        val visuals = listOf(JSONObject(), null, JSONObject(), null, JSONObject())
        assertEquals(listOf(1, 3), missingSceneVisualIndexes(visuals))
        assertEquals(emptyList<Int>(), missingSceneVisualIndexes(listOf(JSONObject(), JSONObject())))
    }

    @Test
    fun clampsRetryDelayAndIgnoresNonRateLimitErrors() {
        assertEquals(120, sceneVisualRetryDelaySeconds("PIXABAY_RATE_LIMITED: Retry after 900 seconds"))
        assertEquals(1, sceneVisualRetryDelaySeconds("OPENVERSE_RATE_LIMITED: Retry after 0 seconds"))
        assertNull(sceneVisualRetryDelaySeconds("SCENE_VISUAL_UNAVAILABLE"))
    }
}
