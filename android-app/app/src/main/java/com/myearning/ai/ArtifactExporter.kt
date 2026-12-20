package com.myearning.ai

import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Shader
import android.graphics.pdf.PdfDocument
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import java.util.zip.ZipFile

object ArtifactExporter {
    internal fun validateBookContent(
        title: String,
        subtitle: String,
        audience: String,
        summary: String,
        chapters: List<Pair<String, String>>,
        sourceNotes: List<String>
    ) {
        require(title.isNotBlank() && subtitle.isNotBlank() && audience.isNotBlank() && summary.isNotBlank()) {
            "Book title, subtitle, audience and summary are required."
        }
        require(chapters.size in 4..8) { "A complete ebook must contain 4–8 chapters." }
        chapters.forEach { (chapterTitle, body) ->
            val words = body.trim().split(Regex("\\s+")).filter { it.isNotBlank() }.size
            require(chapterTitle.isNotBlank() && words >= 700) {
                "A chapter is incomplete. Each chapter must contain at least 700 words."
            }
        }
        require(sourceNotes.any { it.isNotBlank() }) {
            "Book source and verification notes are required."
        }
    }

    internal fun validateBookOutput(output: JSONObject) {
        val chapters = output.optJSONArray("chapters") ?: error("Book chapters are missing.")
        val chapterContent = (0 until chapters.length()).map { index ->
            val chapter = chapters.optJSONObject(index) ?: error("Book chapter is invalid.")
            StudioArtifactValidator.Chapter(chapter.optString("title"), chapter.optString("body"))
        }
        val sources = output.optJSONArray("sourceNotes") ?: error("Book source and verification notes are missing.")
        val sourceContent = (0 until sources.length()).map { sources.optString(it) }
        val keywords = output.optJSONArray("keywords")?.let { array ->
            (0 until array.length()).map { array.optString(it) }
        } ?: emptyList()
        StudioArtifactValidator.validateBook(
            output.optString("title"), output.optString("subtitle"), output.optString("audience"),
            output.optString("summary"), output.optString("positioning"), output.optString("description"),
            keywords, sourceContent, chapterContent
        )
    }

    private fun verifyPdf(file: File) {
        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        PdfRenderer(descriptor).use { renderer ->
            require(renderer.pageCount >= 2) { "Book PDF is missing expected chapter pages." }
            listOf(0, renderer.pageCount - 1).distinct().forEach { index ->
                renderer.openPage(index).use { page ->
                    val bitmap = Bitmap.createBitmap(256, 362, Bitmap.Config.ARGB_8888)
                    try { page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
                    finally { bitmap.recycle() }
                }
            }
        }
    }

    private fun parseProductCsv(content: String): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        val cell = StringBuilder()
        var quoted = false
        var index = 0
        while (index < content.length) {
            val char = content[index]
            if (quoted) {
                when {
                    char == '"' && index + 1 < content.length && content[index + 1] == '"' -> {
                        cell.append('"')
                        index++
                    }
                    char == '"' -> quoted = false
                    else -> cell.append(char)
                }
            } else {
                when {
                    char == '"' && cell.isEmpty() -> quoted = true
                    char == ',' -> {
                        row.add(cell.toString().trim())
                        cell.setLength(0)
                    }
                    char == '\n' -> {
                        row.add(cell.toString().trim())
                        if (row.any { it.isNotEmpty() }) rows.add(row)
                        row = mutableListOf()
                        cell.setLength(0)
                    }
                    char != '\r' -> cell.append(char)
                }
            }
            index++
        }
        require(!quoted) { "Product CSV contains an unterminated quoted cell." }
        row.add(cell.toString().trim())
        if (row.any { it.isNotEmpty() }) rows.add(row)
        return rows
    }

    internal fun validateProductContent(
        customerProblem: String,
        audience: String,
        instructions: String,
        listingDescription: String,
        files: List<Triple<String, String, String>>,
        keywords: List<String>,
        qaChecklist: List<String>
    ) {
        val allowed = mapOf("md" to "text/markdown", "csv" to "text/csv", "html" to "text/html", "txt" to "text/plain", "json" to "application/json")
        val names = mutableSetOf<String>()
        val formats = mutableSetOf<String>()
        val contents = mutableSetOf<String>()
        val placeholderPattern = Regex("\\b(?:lorem ipsum|todo|tbd|coming soon|sample text|insert (?:text|content|details) here|your (?:text|content) here|placeholder)\\b", RegexOption.IGNORE_CASE)
        require(customerProblem.trim().length >= 30 && audience.trim().length >= 15 &&
            instructions.trim().length >= 100 && listingDescription.trim().length >= 180) {
            "Product listing, audience or customer instructions are incomplete."
        }
        require(keywords.map { it.trim().lowercase() }.filter { it.isNotBlank() }.distinct().size >= 3) {
            "A product needs at least three distinct keywords."
        }
        require(qaChecklist.map { it.trim() }.filter { it.isNotBlank() }.distinct().size >= 4) {
            "A product needs at least four actionable QA checks."
        }
        require(files.size >= 2) { "A product needs at least two deliverable files." }
        files.forEach { (name, mime, contentRaw) ->
            val content = contentRaw.trim()
            val extension = name.substringAfterLast('.', "").lowercase()
            require(name.isNotBlank() && !name.contains('/') && !name.contains('\\') &&
                names.add(name.lowercase()) && allowed[extension] == mime.lowercase() &&
                content.length in 200..30000) { "Product file name, MIME type or content is invalid." }
            formats.add(extension)
            val normalized = content.lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()
            require(normalized.isNotBlank() && contents.add(normalized)) { "Product files must contain distinct content." }
            val words = normalized.split(Regex("\\s+")).filter { it.isNotBlank() }
            require(words.size >= 35 && words.distinct().size.toDouble() / words.size >= 0.3) {
                "Product file content is too short or repetitive."
            }
            require(!placeholderPattern.containsMatchIn(content)) { "Product file contains placeholder or unfinished content." }
            val meaningfulLines = content.lines().map { it.trim() }.filter { it.length >= 24 }
            val uniqueLines = meaningfulLines.map { it.lowercase().replace(Regex("\\s+"), " ") }.distinct()
            require(meaningfulLines.size < 5 || uniqueLines.size.toDouble() / meaningfulLines.size >= 0.75) {
                "Product file contains repeated content."
            }
            when (extension) {
                "md" -> require(Regex("(?m)^#{1,3}\\s+.+$").findAll(content).count() >= 2) {
                    "Product Markdown file needs at least two section headings."
                }
                "csv" -> {
                    val rows = parseProductCsv(content)
                    val columns = rows.map { it.size }
                    require(rows.size >= 4 && columns.first() >= 2 && columns.all { it == columns.first() }) {
                        "Product CSV must have a header and at least three consistent data rows."
                    }
                    val header = rows.first().map { it.trim().lowercase() }
                    require(header.all { it.isNotBlank() } && header.distinct().size == header.size) {
                        "Product CSV header fields must be unique."
                    }
                    require(rows.drop(1).all { row -> row.all { it.isNotBlank() } }) {
                        "Product CSV data rows cannot contain empty cells."
                    }
                }
                "html" -> require(Regex("<html\\b", RegexOption.IGNORE_CASE).containsMatchIn(content) &&
                    Regex("<body\\b", RegexOption.IGNORE_CASE).containsMatchIn(content) &&
                    Regex("</body\\s*>", RegexOption.IGNORE_CASE).containsMatchIn(content)) {
                    "Product HTML file is missing its document structure."
                }
                "json" -> {
                    val parsed = try { org.json.JSONTokener(content).nextValue() } catch (_: Exception) {
                        throw IllegalArgumentException("Product JSON file is invalid.")
                    }
                    require(parsed is org.json.JSONObject || parsed is org.json.JSONArray && parsed.length() > 0) {
                        "Product JSON file must contain a non-empty object or array."
                    }
                }
            }
        }
        val instructionLower = instructions.lowercase()
        require(files.all { instructionLower.contains(it.first.lowercase()) }) {
            "Product instructions must explain how to use every included file."
        }
        val actionPattern = Regex("^(?:open|check|confirm|verify|review|test|compare|enter|add|remove|update|save|export|import|calculate|record|complete|customize|configure|print|read|follow|ensure|validate)\\b", RegexOption.IGNORE_CASE)
        val checklistPrefix = Regex("^(?:[-*•]|\\d+[.)])\\s*")
        require(qaChecklist.all { actionPattern.containsMatchIn(it.trim().replaceFirst(checklistPrefix, "")) }) {
            "Every product QA checklist item must start with an actionable task."
        }
        require(formats.size >= 2) { "A digital product must include at least two distinct file formats." }
    }

    fun export(context: Context, studio: String, artifact: JSONObject): File {
        val output = artifact.optJSONObject("output") ?: error("Generated output is missing.")
        val dir = File(context.getExternalFilesDir(android.os.Environment.DIRECTORY_DOCUMENTS) ?: context.filesDir, "MyEarningExports").apply { mkdirs() }
        val titleBase = safeName(output.optString("title").ifBlank { "MyEarningDeliverable" })
        val jobSuffix = safeName(artifact.optString("jobId").take(8))
        val base = titleBase + "_" + jobSuffix
        val target = File(dir, "${base}_package.zip")
        ZipOutputStream(FileOutputStream(target)).use { zip ->
            if (studio == "book") {
                validateBookOutput(output)
                val markdown = bookMarkdown(output)
                val mdFile = File(dir, "${base}.md")
                mdFile.writeText(markdown, Charsets.UTF_8)
                val metadataFile = File(dir, "${base}_publishing_metadata.md")
                metadataFile.writeText(bookPublishingMetadata(output), Charsets.UTF_8)
                val pdfFile = File(dir, "${base}.pdf")
                writePdf(pdfFile, output)
                require(pdfFile.length() > 500) { "PDF export did not pass basic validation." }
                verifyPdf(pdfFile)
                val coverFile = File(dir, "${base}_cover.jpg")
                writeCoverJpeg(coverFile, output)
                require(coverFile.length() > 10000) { "Book cover export did not pass basic validation." }
                val decodedCover = BitmapFactory.decodeFile(coverFile.absolutePath) ?: error("Book cover JPEG could not be decoded.")
                try { require(decodedCover.width == 1600 && decodedCover.height == 2560) { "Book cover dimensions are invalid." } }
                finally { decodedCover.recycle() }
                val epubFile = File(dir, "${base}.epub")
                writeEpub(epubFile, output, coverFile)
                ZipFile(epubFile).use { epub ->
                    val required = listOf("mimetype", "META-INF/container.xml", "OEBPS/content.opf", "OEBPS/nav.xhtml", "OEBPS/cover.xhtml", "OEBPS/images/cover.jpg")
                    required.forEach { name -> require(epub.getEntry(name) != null) { "EPUB is missing $name." } }
                    require(epub.getEntry("OEBPS/chapter1.xhtml") != null) { "EPUB has no readable chapter content." }
                    require(epub.entries().asSequence().firstOrNull()?.name == "mimetype" &&
                        epub.getEntry("mimetype").method == ZipEntry.STORED) { "EPUB mimetype must be the first uncompressed entry." }
                    val chapterCount = output.optJSONArray("chapters")?.length() ?: 0
                    for (chapterIndex in 1..chapterCount) {
                        val chapterEntry = epub.getEntry("OEBPS/chapter$chapterIndex.xhtml")
                            ?: error("EPUB is missing chapter $chapterIndex.")
                        val chapterText = epub.getInputStream(chapterEntry).bufferedReader(Charsets.UTF_8).use { it.readText() }
                        require(chapterText.contains("<h1>") && chapterText.contains("</html>") && chapterText.length > 500) {
                            "EPUB chapter $chapterIndex is empty or malformed."
                        }
                    }
                    val opf = epub.getInputStream(epub.getEntry("OEBPS/content.opf")).bufferedReader(Charsets.UTF_8).use { it.readText() }
                    require(opf.contains("<dc:title>") && opf.contains("<dc:language>en</dc:language>") &&
                        (1..chapterCount).all { opf.contains("chapter$it.xhtml") }) { "EPUB metadata or chapter manifest is incomplete." }
                    epub.entries().asSequence().forEach { entry ->
                        if (!entry.isDirectory) epub.getInputStream(entry).use { run { val buffer = ByteArray(8192); while (it.read(buffer) != -1) { } } }
                    }
                }
                val pdfHeader = pdfFile.inputStream().use { input -> ByteArray(5).also { input.read(it) } }
                require(String(pdfHeader, Charsets.US_ASCII) == "%PDF-") { "PDF file signature is invalid." }
                addFile(zip, mdFile, "book/${base}.md")
                addFile(zip, metadataFile, "book/publishing_metadata.md")
                addFile(zip, pdfFile, "book/${base}.pdf")
                addFile(zip, epubFile, "book/${base}.epub")
                addFile(zip, coverFile, "book/${base}_cover.jpg")
            } else if (studio == "product") {
                val productFiles = output.optJSONArray("files") ?: error("Product files are missing.")
                val fileInputs = (0 until productFiles.length()).map { index ->
                    val item = productFiles.getJSONObject(index)
                    Triple(item.optString("name"), item.optString("mime"), item.optString("content"))
                }
                val keywordsForValidation = output.optJSONArray("keywords")?.let { array ->
                    (0 until array.length()).map { array.optString(it) }
                } ?: emptyList()
                val qaForValidation = output.optJSONArray("qaChecklist")?.let { array ->
                    (0 until array.length()).map { array.optString(it) }
                } ?: emptyList()
                validateProductContent(output.optString("customerProblem"), output.optString("audience"),
                    output.optString("instructions"), output.optString("listingDescription"),
                    fileInputs, keywordsForValidation, qaForValidation)
                val coverFile = File(dir, "${base}_cover.jpg")
                writeProductCoverJpeg(coverFile, output)
                require(coverFile.length() > 10000) { "Product listing cover export did not pass basic validation." }
                addStoredFile(zip, coverFile, "product/cover.jpg")
                val files = output.optJSONArray("files") ?: error("Product files are missing.")
                require(files.length() >= 2) { "Product package is incomplete." }
                val exportNames = productExportFileNames((0 until files.length()).map { files.getJSONObject(it).optString("name") })
                for (i in 0 until files.length()) {
                    val item = files.getJSONObject(i)
                    val name = exportNames[i]
                    val body = item.optString("content")
                    require(name.isNotBlank() && body.isNotBlank()) { "A product file is empty." }
                    addBytes(zip, "product/$name", body.toByteArray(Charsets.UTF_8))
                }
                val keywords = output.optJSONArray("keywords")?.let { a -> (0 until a.length()).joinToString(", ") { a.optString(it) } }.orEmpty()
                val qa = output.optJSONArray("qaChecklist")?.let { a -> (0 until a.length()).joinToString("\n") { "- " + a.optString(it) } }.orEmpty()
                val limitations = output.optJSONArray("limitations")?.let { a -> (0 until a.length()).joinToString("\n") { "- " + a.optString(it) } }.orEmpty()
                val isBudgetKit = BudgetWorkbook.isBudgetKit(output.optString("title"), output.optString("customerProblem"), output.optString("listingDescription"), output.optString("summary"))
                if (isBudgetKit) {
                    val workbook = BudgetWorkbook.createXlsx()
                    require(workbook.size > 5000) { "Budget workbook export is unexpectedly small." }
                    addBytes(zip, "product/Zero-Friction-Budget-Workbook.xlsx", workbook)
                }
                val budgetGuide = if (isBudgetKit) "\n\n## Budget workbook guide\nOpen product/Zero-Friction-Budget-Workbook.xlsx in a compatible spreadsheet app. Start on Dashboard, then replace the sample amounts in Monthly Budget, Savings Goals and Debt Tracker with your own figures. Formula cells calculate planned-versus-actual variance, remaining budget, savings remaining and debt balance. Do not overwrite formula cells. At month end, complete the Monthly Review sheet and save a new copy for the next month. The workbook does not connect to banks, import transactions or provide financial advice. Spreadsheet formula recalculation and appearance can vary by app; review formulas after opening and before relying on totals.\n" else ""
                val readme = "# ${output.optString("title")}\n\nListing cover: product/cover.jpg\n\n## Customer problem\n${output.optString("customerProblem")}\n\n## Intended audience\n${output.optString("audience")}\n\n## Instructions\n${output.optString("instructions")}\n\n## Listing description\n${output.optString("listingDescription")}\n\n## Keywords\n$keywords\n\n## QA checklist\n$qa\n\n## Limitations\n${limitations.ifBlank { "Review the product's stated limitations before use." }}$budgetGuide\n\n## Pricing research note\nNo verified competitor prices, sales or conversion data is available from the connected free research sources. Compare similar public listings manually before setting a selling price.\n\nGenerated by MyEarning AI. Review all content, rights and claims before sale or distribution.\n"
                addBytes(zip, "README.md", readme.toByteArray(Charsets.UTF_8))
            } else error("Shorts are exported by the video renderer.")
        }
        require(target.exists() && target.length() > 300) { "Export package did not pass basic file validation." }
        ZipFile(target).use { packageZip ->
            val entries = packageZip.entries().asSequence().filterNot { it.isDirectory }.toList()
            require(entries.isNotEmpty()) { "Export package contains no deliverable files." }
            entries.forEach { entry ->
                packageZip.getInputStream(entry).use { run { val buffer = ByteArray(8192); while (it.read(buffer) != -1) { } } }
            }
            if (studio == "book") {
                require(entries.any { it.name.endsWith(".md") } &&
                    entries.any { it.name == "book/publishing_metadata.md" } &&
                    entries.any { it.name.endsWith(".pdf") } &&
                    entries.any { it.name.endsWith(".epub") } &&
                    entries.any { it.name.endsWith("_cover.jpg") }) {
                    "Book package is missing its manuscript, listing metadata or required formats."
                }
            } else if (studio == "product") {
                require(entries.any { it.name == "README.md" } &&
                    entries.any { it.name == "product/cover.jpg" } &&
                    entries.count { it.name.startsWith("product/") && it.name != "product/cover.jpg" } >= 2) {
                    "Digital product ZIP is missing its cover, instructions or source files."
                }
                if (BudgetWorkbook.isBudgetKit(output.optString("title"), output.optString("customerProblem"), output.optString("listingDescription"), output.optString("summary"))) {
                    val workbookEntry = packageZip.getEntry("product/Zero-Friction-Budget-Workbook.xlsx")
                        ?: error("Budget workbook is missing from the customer package.")
                    val workbookBytes = packageZip.getInputStream(workbookEntry).use { it.readBytes() }
                    require(workbookBytes.size > 5000 && workbookBytes[0] == 0x50.toByte() && workbookBytes[1] == 0x4b.toByte()) {
                        "Budget workbook is not a valid ZIP-based XLSX container."
                    }
                }
            }
        }
        return target
    }

    fun share(context: Context, file: File, mime: String) {
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(intent, "Share MyEarning AI file"))
    }

    private fun writeProductCoverJpeg(file: File, output: JSONObject) {
        val width = 1200
        val height = 675
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val background = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(0f, 0f, width.toFloat(), height.toFloat(),
                intArrayOf(android.graphics.Color.rgb(19, 35, 77), android.graphics.Color.rgb(83, 47, 132), android.graphics.Color.rgb(16, 112, 125)),
                null, Shader.TileMode.CLAMP)
        }
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), background)
        val accent = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.argb(55, 255, 255, 255)
            style = Paint.Style.STROKE
            strokeWidth = 5f
        }
        canvas.drawCircle(1040f, 90f, 210f, accent)
        canvas.drawCircle(1040f, 90f, 145f, accent)
        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.WHITE
            textSize = 66f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
        }
        val detailPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.rgb(235, 233, 255)
            textSize = 30f
            typeface = Typeface.create("sans-serif", Typeface.NORMAL)
        }
        fun drawWrapped(text: String, paint: Paint, startY: Float, maxLines: Int): Float {
            val words = text.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
            var line = ""
            var y = startY
            var lines = 0
            for (word in words) {
                val candidate = if (line.isEmpty()) word else "$line $word"
                if (paint.measureText(candidate) > width - 120f && line.isNotEmpty()) {
                    canvas.drawText(line, 64f, y, paint)
                    y += if (paint === titlePaint) 78f else 40f
                    lines++
                    if (lines >= maxLines) return y
                    line = word
                } else line = candidate
            }
            if (line.isNotBlank() && lines < maxLines) {
                canvas.drawText(line, 64f, y, paint)
                y += if (paint === titlePaint) 78f else 40f
            }
            return y
        }
        var y = drawWrapped(output.optString("title").ifBlank { "A Useful Digital Toolkit" }, titlePaint, 235f, 3)
        y += 14f
        drawWrapped(output.optString("customerProblem"), detailPaint, y, 3)
        val footer = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.argb(210, 255, 255, 255)
            textSize = 22f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        }
        canvas.drawText("DIGITAL DOWNLOAD  •  MYEARNING AI", 64f, 625f, footer)
        FileOutputStream(file).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 92, it) }
        bitmap.recycle()
    }

    private fun bookPublishingMetadata(output: JSONObject): String {
        val keywords = output.optJSONArray("keywords")?.let { array ->
            (0 until array.length()).joinToString("\n") { "- " + array.optString(it) }
        }.orEmpty()
        val limitations = output.optJSONArray("limitations")?.let { array ->
            (0 until array.length()).joinToString("\n") { "- " + array.optString(it) }
        }.orEmpty()
        return buildString {
            append("# Publishing metadata\n\n")
            append("## Title\n\n").append(output.optString("title")).append("\n\n")
            append("## Subtitle\n\n").append(output.optString("subtitle")).append("\n\n")
            append("## Audience\n\n").append(output.optString("audience")).append("\n\n")
            append("## Positioning\n\n").append(output.optString("positioning")).append("\n\n")
            append("## Store description\n\n").append(output.optString("description")).append("\n\n")
            append("## Keywords\n\n").append(keywords).append("\n\n")
            append("## Sources and verification notes\n\n")
            val sources = output.optJSONArray("sourceNotes") ?: org.json.JSONArray()
            for (i in 0 until sources.length()) append("- ").append(sources.optString(i)).append("\n")
            append("\n## Limitations and review notes\n\n").append(limitations)
            append("\n\nSelect final store categories, price, territories and rights settings manually in the publishing dashboard. Verify all factual claims, references and copyright before upload.\n")
        }
    }

    private fun bookMarkdown(output: JSONObject): String {
        val chapters = output.optJSONArray("chapters") ?: error("Book chapters are missing.")
        val result = StringBuilder("# ${output.optString("title")}\n\n")
        result.append("## ${output.optString("subtitle")}\n\n")
        result.append("Audience: ${output.optString("audience")}\n\n")
        result.append("${output.optString("summary")}\n\n")
        for (i in 0 until chapters.length()) {
            val chapter = chapters.getJSONObject(i)
            result.append("## Chapter ${i + 1}: ${chapter.optString("title")}\n\n")
            result.append(chapter.optString("body")).append("\n\n")
        }
        result.append("## Sources and verification notes\n\n")
        val sources = output.optJSONArray("sourceNotes") ?: org.json.JSONArray()
        for (i in 0 until sources.length()) result.append("- ").append(sources.optString(i)).append("\n")
        result.append("\n## Publishing note\n\nReview facts, references, originality, rights and formatting before publication.\n")
        return result.toString()
    }

    private fun writeCoverJpeg(file: File, output: JSONObject) {
        val width = 1600
        val height = 2560
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val background = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(0f, 0f, width.toFloat(), height.toFloat(),
                intArrayOf(android.graphics.Color.rgb(18, 28, 66), android.graphics.Color.rgb(74, 45, 126), android.graphics.Color.rgb(18, 112, 130)),
                null, Shader.TileMode.CLAMP)
        }
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), background)
        val accent = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.argb(45, 255, 255, 255); style = Paint.Style.STROKE; strokeWidth = 5f }
        canvas.drawCircle(1320f, 360f, 230f, accent)
        canvas.drawCircle(1320f, 360f, 170f, accent)
        canvas.drawCircle(250f, 2140f, 290f, accent)
        val title = output.optString("title").ifBlank { "A Practical Guide" }
        val subtitle = output.optString("subtitle")
        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.WHITE; textSize = 112f
            typeface = Typeface.create("sans-serif", Typeface.BOLD)
        }
        val subtitlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.rgb(238, 232, 255); textSize = 58f
            typeface = Typeface.create("sans-serif", Typeface.NORMAL)
        }
        val smallPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.rgb(250, 214, 130); textSize = 42f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            letterSpacing = 0.08f
        }
        fun wrapped(text: String, paint: Paint, maxWidth: Float): List<String> {
            val result = mutableListOf<String>()
            var line = ""
            text.split(Regex("\\s+")).forEach { word ->
                val candidate = if (line.isBlank()) word else "$line $word"
                if (paint.measureText(candidate) > maxWidth && line.isNotBlank()) {
                    result.add(line); line = word
                } else line = candidate
            }
            if (line.isNotBlank()) result.add(line)
            return result
        }
        var y = 900f
        wrapped(title, titlePaint, 1260f).take(5).forEach { line ->
            canvas.drawText(line, 170f, y, titlePaint); y += 138f
        }
        y += 70f
        wrapped(subtitle, subtitlePaint, 1240f).take(5).forEach { line ->
            canvas.drawText(line, 175f, y, subtitlePaint); y += 82f
        }
        canvas.drawText("MYEARNING AI", 175f, 2290f, smallPaint)
        canvas.drawText("PRACTICAL • ORIGINAL • ACTIONABLE", 175f, 2360f, smallPaint.apply { textSize = 27f })
        FileOutputStream(file).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 92, it) }
        bitmap.recycle()
    }

    private fun writePdf(file: File, output: JSONObject) {
        val document = PdfDocument()
        val pageWidth = 595
        val pageHeight = 842
        val margin = 48f
        val body = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 11f; color = android.graphics.Color.DKGRAY; typeface = Typeface.create("sans-serif", Typeface.NORMAL) }
        val heading = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 19f; color = android.graphics.Color.BLACK; typeface = Typeface.create("sans-serif", Typeface.BOLD) }
        val chapters = output.optJSONArray("chapters") ?: error("Book chapters are missing.")
        var pageNumber = 0
        var page = document.startPage(PdfDocument.PageInfo.Builder(pageWidth, pageHeight, ++pageNumber).create())
        var canvas = page.canvas
        var y = 72f
        fun nextPage() {
            document.finishPage(page)
            page = document.startPage(PdfDocument.PageInfo.Builder(pageWidth, pageHeight, ++pageNumber).create())
            canvas = page.canvas
            y = 60f
        }
        fun drawParagraph(text: String, paint: Paint, lineHeight: Float, gap: Float) {
            val words = text.replace("\n", " ").split(Regex("\\s+"))
            var line = ""
            for (word in words) {
                val candidate = if (line.isEmpty()) word else "$line $word"
                if (paint.measureText(candidate) > pageWidth - margin * 2 && line.isNotEmpty()) {
                    if (y > pageHeight - 65) nextPage()
                    canvas.drawText(line, margin, y, paint)
                    y += lineHeight
                    line = word
                } else line = candidate
            }
            if (line.isNotBlank()) {
                if (y > pageHeight - 65) nextPage()
                canvas.drawText(line, margin, y, paint)
                y += lineHeight
            }
            y += gap
        }
        drawParagraph(output.optString("title"), heading, 25f, 10f)
        drawParagraph(output.optString("subtitle"), body, 16f, 12f)
        drawParagraph(output.optString("summary"), body, 16f, 18f)
        for (i in 0 until chapters.length()) {
            val chapter = chapters.getJSONObject(i)
            drawParagraph("Chapter ${i + 1}: ${chapter.optString("title")}", heading, 25f, 8f)
            drawParagraph(chapter.optString("body"), body, 16f, 16f)
        }
        val sourceNotes = output.optJSONArray("sourceNotes") ?: org.json.JSONArray()
        if (sourceNotes.length() > 0) {
            drawParagraph("Sources and verification notes", heading, 25f, 8f)
            for (i in 0 until sourceNotes.length()) drawParagraph(sourceNotes.optString(i), body, 16f, 8f)
        }
        document.finishPage(page)
        FileOutputStream(file).use { document.writeTo(it) }
        document.close()
    }

    private fun writeEpub(file: File, output: JSONObject, coverFile: File) {
        val chapters = output.optJSONArray("chapters") ?: error("Book chapters are missing.")
        ZipOutputStream(FileOutputStream(file)).use { zip ->
            val mime = "application/epub+zip".toByteArray(Charsets.US_ASCII)
            val entry = ZipEntry("mimetype").apply { method = ZipEntry.STORED; size = mime.size.toLong(); compressedSize = mime.size.toLong(); crc = CRC32().apply { update(mime) }.value }
            zip.putNextEntry(entry); zip.write(mime); zip.closeEntry()
            addBytes(zip, "META-INF/container.xml", """<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>""".toByteArray())
            addFile(zip, coverFile, "OEBPS/images/cover.jpg")
            addBytes(zip, "OEBPS/cover.xhtml", """<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Cover</title><meta charset="utf-8"/></head><body><div style="text-align:center"><img src="images/cover.jpg" alt="Book cover" style="height:100%;max-width:100%"/></div></body></html>""".toByteArray())
            val manifest = StringBuilder("""<item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/><item id="cover-image" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>""")
            val spine = StringBuilder("""<itemref idref="cover-page" linear="yes"/>""")
            val nav = StringBuilder("""<li><a href="cover.xhtml">Cover</a></li>""")
            for (i in 0 until chapters.length()) {
                val chapter = chapters.getJSONObject(i)
                val name = "chapter${i + 1}.xhtml"
                manifest.append("""<item id="c${i + 1}" href="$name" media-type="application/xhtml+xml"/>""")
                spine.append("""<itemref idref="c${i + 1}"/>""")
                nav.append("""<li><a href="$name">${xml(chapter.optString("title"))}</a></li>""")
                val html = """<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${xml(chapter.optString("title"))}</title><meta charset="utf-8"/></head><body><h1>${xml(chapter.optString("title"))}</h1><p>${xml(chapter.optString("body")).replace(10.toChar().toString(), "</p><p>")}</p></body></html>"""
                addBytes(zip, "OEBPS/$name", html.toByteArray(Charsets.UTF_8))
            }
            val sourceNotes = output.optJSONArray("sourceNotes") ?: org.json.JSONArray()
            if (sourceNotes.length() > 0) {
                manifest.append("""<item id="sources" href="sources.xhtml" media-type="application/xhtml+xml"/>""")
                spine.append("""<itemref idref="sources"/>""")
                nav.append("""<li><a href="sources.xhtml">Sources and verification notes</a></li>""")
                val sourceBody = (0 until sourceNotes.length()).joinToString("") { "<li>" + xml(sourceNotes.optString(it)) + "</li>" }
                val sourcesHtml = """<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Sources and verification notes</title><meta charset="utf-8"/></head><body><h1>Sources and verification notes</h1><ul>$sourceBody</ul></body></html>"""
                addBytes(zip, "OEBPS/sources.xhtml", sourcesHtml.toByteArray(Charsets.UTF_8))
            }
            addBytes(zip, "OEBPS/nav.xhtml", """<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><h1>Contents</h1><ol>$nav</ol></nav></body></html>""".toByteArray())
            val packageXml = """<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:uuid:${java.util.UUID.randomUUID()}</dc:identifier><dc:title>${xml(output.optString("title"))}</dc:title><dc:language>en</dc:language><dc:creator>MyEarning AI</dc:creator><meta property="dcterms:modified">${java.time.Instant.now()}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>$manifest</manifest><spine>$spine</spine></package>"""
            addBytes(zip, "OEBPS/content.opf", packageXml.toByteArray(Charsets.UTF_8))
        }
    }

    internal fun addStoredFile(zip: ZipOutputStream, file: File, entryName: String) {
        val crc = CRC32()
        file.inputStream().use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                crc.update(buffer, 0, count)
            }
        }
        val size = file.length()
        val entry = ZipEntry(entryName).apply {
            method = ZipEntry.STORED
            this.size = size
            compressedSize = size
            this.crc = crc.value
        }
        zip.putNextEntry(entry)
        file.inputStream().use { it.copyTo(zip) }
        zip.closeEntry()
    }

    private fun addFile(zip: ZipOutputStream, file: File, entryName: String) {
        zip.putNextEntry(ZipEntry(entryName)); file.inputStream().use { it.copyTo(zip) }; zip.closeEntry()
    }
    private fun addBytes(zip: ZipOutputStream, name: String, bytes: ByteArray) {
        zip.putNextEntry(ZipEntry(name)); zip.write(bytes); zip.closeEntry()
    }
    private fun safeName(value: String): String = value.lowercase().replace(Regex("[^a-z0-9._-]+"), "_").trim('_').take(80).ifBlank { "deliverable" }

    internal fun productExportFileNames(fileNames: List<String>): List<String> {
        val used = mutableSetOf<String>()
        return fileNames.mapIndexed { index, value ->
            val base = safeName(value)
            var candidate = base
            var collision = 1
            while (!used.add(candidate)) {
                candidate = "${index + 1}_${collision}_$base"
                collision++
            }
            candidate
        }
    }
    private fun xml(value: String): String = value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&apos;")
}
