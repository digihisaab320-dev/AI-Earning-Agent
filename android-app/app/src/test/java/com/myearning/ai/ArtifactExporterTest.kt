package com.myearning.ai

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import java.util.zip.ZipEntry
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
    fun acceptsCompleteDigitalProductWithDistinctStructuredFiles() {
        val markdown = "# Weekly Planner\n\n## Plan\n\nSet weekly priorities and write one practical next action for every important task. Review your progress at the end of each day and move unfinished work to the next planning period.\n\n## Review\n\nRecord what worked, identify blockers, and choose one improvement for the next week. Keep the plan realistic and update it consistently.\n"
        val csv = "date,priority,task,status,notes\n2026-01-01,high,Plan weekly goals,not started,Write three measurable goals and choose the most important first action for Monday morning.\n2026-01-02,medium,Review progress,in progress,Check completed work and record any blockers before changing the remaining task priorities.\n2026-01-03,low,Prepare next week,not started,Move unfinished tasks forward and write one practical improvement for the next planning cycle.\n"
        ArtifactExporter.validateProductContent(
            "Busy people need a clear weekly planning system to organize priorities and track next actions.",
            "Busy individuals and independent learners",
            "Open planner.md and set weekly priorities. Add each task to tracker.csv, choose a date and priority, update status while working, and review unfinished tasks at the end of the week.",
            "A practical weekly planning kit for busy people. Includes a Markdown worksheet and a structured CSV tracker with date, priority, task, status and notes columns. Edit with a text editor or spreadsheet app.",
            listOf(Triple("planner.md", "text/markdown", markdown), Triple("tracker.csv", "text/csv", csv)),
            listOf("planner", "weekly", "productivity"),
            listOf("Check dates", "Check status values", "Review priorities", "Open in spreadsheet")
        )
    }

    @Test
    fun acceptsQuotedCsvCellsAndNumberedActionableChecklistItems() {
        val markdown = "# Weekly Planner\n\n## Plan\n\nSet weekly priorities and write one practical next action for every important task. Review your progress at the end of each day and move unfinished work to the next planning period.\n\n## Review\n\nRecord what worked, identify blockers, and choose one improvement for the next week. Keep the plan realistic and update it consistently.\n"
        val csv = "date,priority,task,status,notes\n2026-01-01,high,Plan weekly goals,not started,\"Write three measurable goals, then choose the most important first action.\"\n2026-01-02,medium,Review progress,in progress,Check completed work and record any blockers before changing the remaining task priorities.\n2026-01-03,low,Prepare next week,not started,Move unfinished tasks forward and write one practical improvement for the next planning cycle.\n"
        ArtifactExporter.validateProductContent(
            "Busy people need a clear weekly planning system to organize priorities and track next actions.",
            "Busy individuals and independent learners",
            "Open planner.md and add each task to tracker.csv. Review priorities and update each task status during the week.",
            "A practical weekly planning kit for busy people. Includes a Markdown worksheet and a structured CSV tracker with date, priority, task, status and notes columns. Edit with a text editor or spreadsheet app.",
            listOf(Triple("planner.md", "text/markdown", markdown), Triple("tracker.csv", "text/csv", csv)),
            listOf("planner", "weekly", "productivity"),
            listOf("1. Check dates", "2. Review status values", "3. Update priorities", "4. Open in spreadsheet")
        )
    }

    @Test
    fun rejectsPlaceholderContentNonActionableQaAndMissingFileInstructions() {
        val markdown = "# Weekly Planner\n\n## Plan\n\nSet weekly priorities and write one practical next action for every important task. Review your progress at the end of each day and move unfinished work to the next planning period.\n\n## Review\n\nRecord what worked, identify blockers, and choose one improvement for the next week. Keep the plan realistic and update it consistently.\n"
        val csv = "date,priority,task,status,notes\n2026-01-01,high,Plan weekly goals,not started,Write three measurable goals and choose the most important first action.\n2026-01-02,medium,Review progress,in progress,Check completed work and record any blockers before changing the remaining task priorities.\n2026-01-03,low,Prepare next week,not started,Move unfinished tasks forward and write one practical improvement for the next planning cycle.\n"
        val files = listOf(Triple("planner.md", "text/markdown", markdown), Triple("tracker.csv", "text/csv", csv))
        val problem = "Busy people need a clear weekly planning system to organize priorities and track next actions."
        val audience = "Busy individuals and independent learners"
        val instructions = "Open planner.md and add each task to tracker.csv. Review priorities and update each task status during the week."
        val listing = "A practical weekly planning kit for busy people. Includes a Markdown worksheet and a structured CSV tracker with date, priority, task, status and notes columns. Edit with a text editor or spreadsheet app."
        val keywords = listOf("planner", "weekly", "productivity")
        val qa = listOf("Check dates", "Review status values", "Update priorities", "Open in spreadsheet")

        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateProductContent(
                problem, audience, instructions, listing,
                listOf(files[0].copy(third = markdown + "\n\nTODO: insert content here."), files[1]),
                keywords, qa
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateProductContent(
                problem, audience, instructions, listing, files, keywords,
                listOf("Looks good", "Looks fine", "Seems okay", "Ready to go")
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateProductContent(
                problem, audience, "Use the planner to plan tasks and track your progress throughout the week.",
                listing, files, keywords, qa
            )
        }
    }

    @Test
    fun rejectsDigitalProductWithDuplicateOrMalformedFiles() {
        val repeated = "# Planner\n\n## Plan\n\n" + List(40) { "useful task planning detail" }.joinToString(" ")
        val csv = "a,b\n1,2\n3,4\n5,6\n"
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateProductContent(
                "A specific customer problem that needs a clear practical solution.",
                "Busy independent learners", "Use this file to plan your week and track every task. ".repeat(3),
                "A complete planning kit with clear deliverables and practical usage instructions for busy people. ".repeat(3),
                listOf(Triple("one.md", "text/markdown", repeated), Triple("two.md", "text/markdown", repeated)),
                listOf("one", "two", "three"), listOf("a", "b", "c", "d")
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateProductContent(
                "A specific customer problem that needs a clear practical solution.",
                "Busy independent learners", "Use this file to plan your week and track every task. ".repeat(3),
                "A complete planning kit with clear deliverables and practical usage instructions for busy people. ".repeat(3),
                listOf(Triple("one.md", "text/markdown", repeated), Triple("two.csv", "text/csv", csv)),
                listOf("one", "two", "three"), listOf("a", "b", "c", "d")
            )
        }
    }

    @Test
    fun storesProductCoverWithoutDeflationForWorkerZipVerification() {
        val source = File.createTempFile("product-cover", ".jpg")
        val archive = File.createTempFile("product-package", ".zip")
        val jpeg = ByteArray(1200) { (it % 251).toByte() }.apply {
            this[0] = 0xff.toByte()
            this[1] = 0xd8.toByte()
            this[size - 2] = 0xff.toByte()
            this[size - 1] = 0xd9.toByte()
        }
        try {
            source.writeBytes(jpeg)
            ZipOutputStream(FileOutputStream(archive)).use { zip ->
                ArtifactExporter.addStoredFile(zip, source, "product/cover.jpg")
            }
            ZipFile(archive).use { zip ->
                val entry = zip.getEntry("product/cover.jpg")
                assertEquals(ZipEntry.STORED, entry.method)
                assertEquals(jpeg.size.toLong(), entry.size)
                assertArrayEquals(jpeg, zip.getInputStream(entry).use { it.readBytes() })
            }
        } finally {
            source.delete()
            archive.delete()
        }
    }

    @Test
    fun productExportNamesStayUniqueAfterSanitizationAndSuffixCollisions() {
        assertEquals(
            listOf("my_file.md", "2_1_my_file.md", "3_1_2_1_my_file.md", "4_1_my_file.md"),
            ArtifactExporter.productExportFileNames(
                listOf("my file.md", "my@file.md", "2_1_my_file.md", "my file.md")
            )
        )
    }

}
