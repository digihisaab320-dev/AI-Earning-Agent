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
    fun rejectsPlaceholderContentAndNonActionableProductQa() {
        val markdown = "# Weekly Planner\n\n## Plan\n\nSet weekly priorities and write one practical next action for every important task. Review your progress at the end of each day and move unfinished work to the next planning period.\n\n## Review\n\nRecord what worked, identify blockers, and choose one improvement for the next week. Keep the plan realistic and update it consistently.\n"
        val csv = "date,priority,task,status,notes\n2026-01-01,high,Plan weekly goals,not started,Write three measurable goals and choose the most important first action.\n2026-01-02,medium,Review progress,in progress,Check completed work and record any blockers before changing the remaining task priorities.\n2026-01-03,low,Prepare next week,not started,Move unfinished tasks forward and write one practical improvement for the next planning cycle.\n"
        val files = listOf(Triple("planner.md", "text/markdown", markdown), Triple("tracker.csv", "text/csv", csv))
        val base = arrayOf(
            "Busy people need a clear weekly planning system to organize priorities and track next actions.",
            "Busy individuals and independent learners",
            "Open planner.md and add each task to tracker.csv. Review priorities and update each task status during the week.",
            "A practical weekly planning kit for busy people. Includes a Markdown worksheet and a structured CSV tracker with date, priority, task, status and notes columns. Edit with a text editor or spreadsheet app.",
            files,
            listOf("planner", "weekly", "productivity")
        )
        assertThrows(IllegalArgumentException::class.java) {
            ArtifactExporter.validateProductContent(
                base[0] as String, base[1] as String, base[2] as String, base[3] as String,
                listOf(files[0].copy(third = markdown + "\\n\\nTODO: insert content here."), files[1]),
                base[5] as List<String>, listOf("Looks good", "Looks fine", "Seems okay", "Ready to go")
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

}
