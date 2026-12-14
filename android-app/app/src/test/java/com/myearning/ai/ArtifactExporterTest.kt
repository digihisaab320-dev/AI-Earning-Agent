package com.myearning.ai

import org.junit.Assert.assertThrows
import org.junit.Test

class ArtifactExporterTest {
    private fun words(count: Int) = List(count) { "word" }.joinToString(" ")

    private fun chapters(count: Int = 4, wordCount: Int = 700) =
        List(count) { index -> "Chapter ${index + 1}" to words(wordCount) }

    @Test
    fun acceptsCompleteBookAtMinimumRequirements() {
        ArtifactExporter.validateBookContent(
            "A useful book", "A practical subtitle", "New learners",
            "A clear summary of the book.", chapters(), listOf("Source checked")
        )
    }

    @Test
    fun rejectsChapterBelowMinimumWordCount() {
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookContent(
                "A useful book", "A practical subtitle", "New learners",
                "A clear summary.", chapters(wordCount = 699), listOf("Source checked")
            )
        }
    }

    @Test
    fun rejectsChapterCountOutsideFourToEight() {
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookContent(
                "A useful book", "A practical subtitle", "New learners",
                "A clear summary.", chapters(count = 3), listOf("Source checked")
            )
        }
    }

    @Test
    fun rejectsMissingPublishingMetadataAndSourceNotes() {
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookContent(
                "A useful book", "", "New learners",
                "A clear summary.", chapters(), listOf("Source checked")
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookContent(
                "A useful book", "A practical subtitle", "New learners",
                "A clear summary.", chapters(), emptyList()
            )
        }
    }
}
