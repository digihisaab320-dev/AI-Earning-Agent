package com.myearning.ai

object StudioArtifactValidator {
    data class Chapter(val title: String, val body: String)
    fun wordCount(text: String): Int = text.trim().split(Regex("\\s+")).count { it.isNotBlank() }

    fun validateBook(title: String, subtitle: String, audience: String, summary: String,
        positioning: String, description: String, keywords: List<String>, sourceNotes: List<String>,
        chapters: List<Chapter>) {
        require(title.isNotBlank() && subtitle.isNotBlank() && audience.isNotBlank() &&
            summary.isNotBlank() && positioning.isNotBlank() && description.length >= 200) {
            "Book title, subtitle, audience, summary, positioning and a substantial store description are required."
        }
        require(keywords.count { it.isNotBlank() } >= 3) { "Book needs at least three store keywords." }
        require(sourceNotes.any { it.isNotBlank() }) { "Book needs source or manual-verification notes." }
        require(chapters.size in 4..6) { "Book must contain four to six complete chapters." }
        chapters.forEachIndexed { index, chapter ->
            require(chapter.title.isNotBlank() && wordCount(chapter.body) >= 700) {
                "Chapter \${index + 1} is incomplete; each chapter needs at least 700 words."
            }
        }
    }

    fun validateShort(script: String, seconds: List<Int>, captions: List<String>, visualBriefs: List<String>) {
        require(wordCount(script) in 80..105) { "Script must contain 80–105 words for this 40-second Short." }
        require(seconds.size == 5 && seconds.all { it in 1..20 } && seconds.sum() == 40) {
            "Short must contain five timed scenes totaling exactly 40 seconds."
        }
        require(captions.size == 5 && captions.all { it.isNotBlank() && it.length <= 140 }) {
            "Each scene needs a readable caption of at most 140 characters."
        }
        require(visualBriefs.size == 5 && visualBriefs.all { it.isNotBlank() }) {
            "Every scene needs a visual direction."
        }
    }
}
