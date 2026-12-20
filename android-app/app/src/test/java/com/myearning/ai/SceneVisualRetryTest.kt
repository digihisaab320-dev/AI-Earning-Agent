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
    fun preservesPerSceneProviderFailureReasonsInFinalError() {
        assertEquals("Scene 6: HORDE_SHARED_DAILY_CAP_REACHED", sceneVisualFailureSummary(mapOf(5 to "HORDE_SHARED_DAILY_CAP_REACHED")))
    }

    @Test
    fun sceneFailureSummaryIsOrderedAndBounded() {
        val failures = mapOf(5 to "HORDE_SHARED_DAILY_CAP_REACHED", 1 to "FLUX_IMAGE_TIMEOUT")
        assertEquals("Scene 2: FLUX_IMAGE_TIMEOUT | Scene 6: HORDE_SHARED_DAILY_CAP_REACHED", sceneVisualFailureSummary(failures))
        assertEquals("Scene 2: FLUX_IMAGE_TIMEOUT", sceneVisualFailureSummary(failures, limit = 1))
    }

    @Test
    fun clampsRetryDelayAndIgnoresNonRateLimitErrors() {
        assertEquals(120, sceneVisualRetryDelaySeconds("PIXABAY_RATE_LIMITED: Retry after 900 seconds"))
        assertEquals(1, sceneVisualRetryDelaySeconds("OPENVERSE_RATE_LIMITED: Retry after 0 seconds"))
        assertNull(sceneVisualRetryDelaySeconds("SCENE_VISUAL_UNAVAILABLE"))
    }
}

    @Test
    fun recognizesGenericHttp429AsRetryableButNotOtherProviderErrors() {
        assertEquals(60, sceneVisualRetryDelaySeconds("HTTP 429 Too Many Requests"))
        assertNull(sceneVisualRetryDelaySeconds("HTTP 503 Service Unavailable"))
    }
