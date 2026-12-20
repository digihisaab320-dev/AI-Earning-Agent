package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class LongVideoScriptValidatorTest {
    @Test fun acceptsFixedTargetFromSceneVoiceovers() {
        val scenes = List(10) { index -> List(130) { "scene${index}word" }.joinToString(" ") }
        assertEquals(1300, LongVideoScriptValidator.validate(scenes, 420_000L))
    }

    @Test fun acceptsEighteenSceneNarrationWithinFixedWordTarget() {
        val scenes = List(18) { index -> List(73) { "scene${index}word" }.joinToString(" ") }
        assertEquals(1314, LongVideoScriptValidator.validate(scenes, 420_000L))
    }

    @Test fun rejectsTheReported773WordFailureWithFixedTargetDiagnostics() {
        val scenes = List(10) { index -> List(if (index < 3) 78 else 77) { "word" }.joinToString(" ") }
        val error = assertThrows(IllegalArgumentException::class.java) { LongVideoScriptValidator.validate(scenes, 420_000L) }
        assertEquals(true, error.message!!.contains("773 words; expected 1200–1400"))
    }

    @Test fun acceptsBothWordCountBoundariesAndRejectsOutOfRangeAudio() {
        assertEquals(1200, LongVideoScriptValidator.validate(listOf(List(1200) { "word" }.joinToString(" ")), 300_000L))
        assertEquals(1400, LongVideoScriptValidator.validate(listOf(List(1400) { "word" }.joinToString(" ")), 600_000L))
        assertThrows(IllegalArgumentException::class.java) {
            LongVideoScriptValidator.validate(listOf(List(1300) { "word" }.joinToString(" ")), 601_000L)
        }
    }
}
