package com.myearning.ai

import org.json.JSONArray
import org.json.JSONObject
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

    @Test
    fun validatesGeneratedJsonBeforeExport() {
        val chapterArray = JSONArray()
        chapters().forEach { (title, body) ->
            chapterArray.put(JSONObject().put("title", title).put("body", body))
        }
        val output = JSONObject()
            .put("title", "A useful book")
            .put("subtitle", "A practical subtitle")
            .put("audience", "New learners")
            .put("summary", "A clear summary.")
            .put("chapters", chapterArray)
            .put("sourceNotes", JSONArray().put("Source checked"))

        ArtifactExporter.validateBookOutput(output)
    }

    @Test
    fun rejectsMalformedGeneratedJson() {
        val output = JSONObject()
            .put("title", "A useful book")
            .put("subtitle", "A practical subtitle")
            .put("audience", "New learners")
            .put("summary", "A clear summary.")
            .put("chapters", JSONArray())
            .put("sourceNotes", JSONArray().put("Source checked"))

        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateBookOutput(output)
        }
    }
}
