package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class LongVideoScriptValidatorTest {
    @Test fun acceptsSixMinuteNarrationFromSceneVoiceovers() {
        val scenes = List(10) { index -> List(100) { "scene${index}word" }.joinToString(" ") }
        assertEquals(1000, LongVideoScriptValidator.validate(scenes, 360_000L))
    }

    @Test fun rejectsNarrationBelowTargetWithUsefulDiagnostics() {
        val scenes = List(10) { List(90) { "word" }.joinToString(" ") }
        val error = assertThrows(IllegalArgumentException::class.java) { LongVideoScriptValidator.validate(scenes, 360_000L) }
        assertEquals(true, error.message!!.contains("900 words; expected 972–1152"))
    }

    @Test fun matchesWorkerBoundsAtFiveAndTenMinutes() {
        assertEquals(810, LongVideoScriptValidator.validate(listOf(List(810) { "word" }.joinToString(" ")), 300_000L))
        assertEquals(1920, LongVideoScriptValidator.validate(listOf(List(1920) { "word" }.joinToString(" ")), 600_000L))
    }
}
