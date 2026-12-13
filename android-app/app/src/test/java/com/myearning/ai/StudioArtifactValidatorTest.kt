package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class StudioArtifactValidatorTest {
    private val chapter = StudioArtifactValidator.Chapter("Chapter", (1..710).joinToString(" ") { "useful" })

    @Test fun acceptsCompleteBookAndRejectsShortChapter() {
        StudioArtifactValidator.validateBook(
            "Title", "Subtitle", "Audience", "Summary", "Positioning",
            "This practical guide gives readers a clear framework, detailed examples, actionable steps, common mistakes to avoid, and a repeatable process they can use immediately. It explains the reasoning behind each step and includes enough context for beginners to apply the material with confidence.",
            listOf("one", "two", "three"), listOf("manual verification"),
            listOf(chapter, chapter, chapter, chapter)
        )
        assertThrows(IllegalArgumentException::class.java) {
            StudioArtifactValidator.validateBook(
                "Title", "Subtitle", "Audience", "Summary", "Positioning",
                "This practical guide gives readers a clear framework, detailed examples, actionable steps, common mistakes to avoid, and a repeatable process they can use immediately. It explains the reasoning behind each step and includes enough context for beginners to apply the material with confidence.",
                listOf("one", "two", "three"), listOf("manual verification"),
                listOf(chapter.copy(body = "too short"), chapter, chapter, chapter)
            )
        }
    }

    @Test fun validatesExactlyFortySecondFiveSceneShort() {
        val script = (1..90).joinToString(" ") { "word" }
        StudioArtifactValidator.validateShort(script, listOf(8, 8, 8, 8, 8),
            listOf("Hook", "Point one", "Point two", "Point three", "Takeaway"),
            listOf("Visual one", "Visual two", "Visual three", "Visual four", "Visual five"))
        assertEquals(90, StudioArtifactValidator.wordCount(script))
        assertThrows(IllegalArgumentException::class.java) {
            StudioArtifactValidator.validateShort(script, listOf(8, 8, 8, 8, 7),
                listOf("a", "b", "c", "d", "e"), listOf("a", "b", "c", "d", "e"))
        }
    }
}
