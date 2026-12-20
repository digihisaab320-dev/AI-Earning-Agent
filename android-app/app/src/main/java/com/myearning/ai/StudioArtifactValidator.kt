package com.myearning.ai

object StudioArtifactValidator {
    data class Chapter(val title: String, val body: String)
    fun wordCount(text: String): Int = text.trim().split(Regex("\\s+")).count { it.isNotBlank() }

    fun validateBook(title: String, subtitle: String, audience: String, summary: String,
        positioning: String, description: String, keywords: List<String>, sourceNotes: List<String>,
        chapters: List<Chapter>) {
        require(title.isNotBlank() && subtitle.isNotBlank() && audience.isNotBlank() &&
            summary.isNotBlank() && positioning.isNotBlank() && description.trim().length >= 200) {
            "Book title, subtitle, audience, summary, positioning and a substantial store description are required."
        }
        require(keywords.map { it.trim().lowercase() }.filter { it.isNotBlank() }.distinct().size >= 3) {
            "Book needs at least three distinct store keywords."
        }
        require(sourceNotes.any { it.isNotBlank() }) { "Book needs source or manual-verification notes." }
        require(chapters.size in 4..6) { "Book must contain four to six complete chapters." }
        chapters.forEachIndexed { index, chapter ->
            require(chapter.title.isNotBlank() && wordCount(chapter.body) >= 700) {
                "Chapter ${index + 1} is incomplete; each chapter needs at least 700 words."
            }
        }
        val normalizedTitles = chapters.map { it.title.trim().lowercase().replace(Regex("\\s+"), " ") }
        require(normalizedTitles.distinct().size == chapters.size) {
            "Book chapters must have distinct titles."
        }
        val normalizedBodies = chapters.map { it.body.trim().lowercase().replace(Regex("\\s+"), " ") }
        require(normalizedBodies.distinct().size == chapters.size) {
            "Book chapters must contain distinct content, not repeated copies."
        }
    }
}
