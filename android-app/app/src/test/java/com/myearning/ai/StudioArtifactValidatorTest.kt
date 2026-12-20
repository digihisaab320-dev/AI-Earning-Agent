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
            listOf(chapter.copy(title = "Chapter 1"), chapter.copy(title = "Chapter 2", body = (1..710).joinToString(" ") { "second" }), chapter.copy(title = "Chapter 3", body = (1..710).joinToString(" ") { "third" }), chapter.copy(title = "Chapter 4", body = (1..710).joinToString(" ") { "fourth" }))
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

    @Test fun rejectsMissingStoreMetadataAndMoreThanSixChapters() {
        assertThrows(IllegalArgumentException::class.java) {
            StudioArtifactValidator.validateBook("Title", "Subtitle", "Audience", "Summary", "Positioning", "short",
                listOf("one", "two", "three"), listOf("verify"),
                listOf(chapter, chapter, chapter, chapter))
        }
        assertThrows(IllegalArgumentException::class.java) {
            StudioArtifactValidator.validateBook("Title", "Subtitle", "Audience", "Summary", "Positioning",
                "This practical guide gives readers a clear framework, detailed examples, actionable steps, common mistakes to avoid, and a repeatable process they can use immediately. It explains the reasoning behind each step and includes enough context for beginners to apply the material with confidence.",
                listOf("one", "two", "three"), listOf("verify"),
                listOf(chapter, chapter, chapter, chapter, chapter, chapter, chapter))
        }
    }

    @Test fun countsWordsConsistently() {
        assertEquals(710, StudioArtifactValidator.wordCount(chapter.body))
    }

    @Test fun rejectsDuplicateChapterTitlesAndRepeatedChapterBodies() {
        val valid = listOf(
            chapter.copy(title = "Chapter 1"),
            chapter.copy(title = "Chapter 2", body = (1..710).joinToString(" ") { "different" }),
            chapter.copy(title = "Chapter 3", body = (1..710).joinToString(" ") { "third" }),
            chapter.copy(title = "Chapter 4", body = (1..710).joinToString(" ") { "fourth" })
        )
        fun validate(chapters: List<StudioArtifactValidator.Chapter>) =
            StudioArtifactValidator.validateBook(
                "Title", "Subtitle", "Audience", "Summary", "Positioning",
                "This practical guide gives readers a clear framework, detailed examples, actionable steps, common mistakes to avoid, and a repeatable process they can use immediately. It explains the reasoning behind each step and includes enough context for beginners to apply the material with confidence.",
                listOf("one", "two", "three"), listOf("manual verification"), chapters
            )
        assertThrows(IllegalArgumentException::class.java) { validate(valid.map { it.copy(title = "Repeated") }) }
        assertThrows(IllegalArgumentException::class.java) {
            validate(valid.mapIndexed { index, item -> if (index == 1) item.copy(body = valid[0].body) else item })
        }
    }

}
