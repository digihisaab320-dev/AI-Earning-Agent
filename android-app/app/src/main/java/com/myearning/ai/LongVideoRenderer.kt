package com.myearning.ai

import android.content.Context
import android.graphics.*
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.*
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale

/** Local 16:9 narrated MP4 renderer. Narration is synthesized per scene to stay within Android TTS limits. */
class LongVideoRenderer(context: Context, private val api: AgentApiClient) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    fun render(artifact: JSONObject, callback: (File?, String) -> Unit) {
        try {
            val out = artifact.optJSONObject("output") ?: error("Long-video artifact is missing.")
            require(out.optString("format") == "youtube_long") { "This is not a long-form video draft." }
            val scenes = out.optJSONArray("scenes") ?: error("Scene plan is missing.")
            require(scenes.length() in 8..18) { "Long videos need 8–18 scenes." }
            val data = (0 until scenes.length()).map { scenes.getJSONObject(it) }
            require(data.all { it.optInt("seconds") >= 10 && it.optString("caption").isNotBlank() &&
                it.optString("visualBrief").isNotBlank() && it.optString("voiceover").trim().split(Regex("\\s+")).size >= 20 }) {
                "Every scene needs timing, visual brief, caption and narration."
            }
            val target = data.sumOf { it.optInt("seconds").toLong() } * 1000L
            require(target in 300_000L..600_000L) { "Long video must be 5–10 minutes." }
            // Scene voiceovers are the actual text sent to Gemini TTS. The top-level
            // script field is display metadata and may be stale or formatted differently.
            // Validate the exact narration source used below, with the same bounds as Worker.
            val narrationParts = data.map { it.optString("voiceover").trim() }
            LongVideoScriptValidator.validate(narrationParts, target)
            val lang = out.optString("language", "English")
            val locale = when (lang) { "Urdu" -> Locale.forLanguageTag("ur-PK"); "Hindi" -> Locale.forLanguageTag("hi-IN"); else -> Locale.US }
            val dir = File(app.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: app.filesDir, "MyEarningLongVideos").apply { mkdirs() }
            val suffix = artifact.optString("jobId").filter { it.isLetterOrDigit() || it == '-' }.take(16).ifBlank { System.currentTimeMillis().toString() }
            val video = File(dir, "MyEarning_Long_Cinematic_" + suffix + ".mp4")
            if (video.exists() && verify(video) && out.optJSONArray("mediaAssets")?.length() == data.size &&
                out.optString("description").contains("Visual credits (")) {
                callback(video, "Verified 16:9 long-form MP4 with Gemini narration and licensed photographic scenes.")
                return
            }
            video.delete()
            val visualResponse = findSceneVisualsWithRetry(
                data.map { it.optString("visualBrief") },
                out.optJSONObject("characterBible")?.optString("description")
            )
            val visualAssets = visualResponse.optJSONArray("assets") ?: JSONArray()
            require(visualResponse.optBoolean("ready") && visualAssets.length() == data.size) {
                "Distinct licensed photo visuals could not be found for every Long Video scene. Video remains blocked instead of using generic icons or text cards."
            }
            val visualRights = MediaLicenseGate.validate(visualAssets)
            require(visualRights.accepted) { visualRights.message }
            out.put("mediaAssets", visualAssets)
            out.put("visualsReady", true)
            appendVisualCredits(out, visualAssets)
            val images = data.mapIndexed { i, scene ->
                val asset = visualAssets.getJSONObject(i)
                val sourceFile = File(dir, "scene_source_" + suffix + "_" + i + ".img")
                val file = File(dir, "scene_photo_" + suffix + "_" + i + ".jpg")
                api.downloadSceneVisual(asset.optString("imageUrl"), sourceFile)
                val source = BitmapFactory.decodeFile(sourceFile.absolutePath)
                    ?: error("Licensed photo for scene ${i + 1} could not be decoded.")
                val bitmap = try {
                    CinematicPhotoFrame.render(source, out.optString("title"), scene.optString("caption"), 1920, 1080, i)
                } finally {
                    source.recycle()
                    sourceFile.delete()
                }
                val compressed = try { FileOutputStream(file).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 92, it) } } finally { bitmap.recycle() }
                require(compressed && file.length() > 20_000L) { "Photo scene ${i + 1} could not be saved at publish quality." }
                file
            }
            val voiceParts = data.map { it.optString("voiceover").trim() }
            val voiceChunks = voiceParts.chunked(3)
            val audio = voiceChunks.indices.map { File(dir, "voice_chunk_" + suffix + "_" + it + ".wav") }
            try {
                val narration = synthesize(voiceParts, audio, lang)
                val sceneDurationsMs = narration.sceneDurationsMs
                val actualDuration = narration.totalDurationMs
                if (actualDuration !in 300_000L..600_000L) {
                    val actualMinutes = actualDuration / 60_000L
                    val remainingSeconds = (actualDuration % 60_000L) / 1000L
                    error("Generated narration is ${actualMinutes}m ${remainingSeconds}s; long-video narration must be 5–10 minutes. Regenerate the scene voiceovers.")
                }
                export(images, audio, sceneDurationsMs, actualDuration, video) { file, result ->
                    images.forEach { it.delete() }; audio.forEach { it.delete() }
                    callback(file, result + " Original ambient music mixed under narration. " + narration.message)
                }
            } catch (e: Exception) {
                images.forEach { it.delete() }; audio.forEach { it.delete() }; callback(null, e.message ?: "Narration validation failed.")
            }
        } catch (e: Exception) { callback(null, readablePreviewError(e, "Could not prepare long video.")) }
    }


    /** Retry one provider-wide image-search rate limit without regenerating or changing the approved scene plan. */
    private fun findSceneVisualsWithRetry(briefs: List<String>, characterDescription: String?): JSONObject {
        var attempt = 0
        while (true) {
            try {
                return api.findSceneVisuals(briefs, characterDescription)
            } catch (error: Exception) {
                val raw = error.message.orEmpty()
                val rateLimited = raw.contains("OPENVERSE_RATE_LIMITED", ignoreCase = true) ||
                    raw.contains("OPENVERSE_SEARCH_FAILED_429", ignoreCase = true) ||
                    raw.contains("PIXABAY_RATE_LIMITED", ignoreCase = true) ||
                    raw.contains("PIXABAY_SEARCH_FAILED_429", ignoreCase = true) ||
                    Regex("HTTP\\s*429", RegexOption.IGNORE_CASE).containsMatchIn(raw)
                if (!rateLimited || attempt >= 1) throw error
                val retryAfter = Regex("Retry after (\\d+) seconds", RegexOption.IGNORE_CASE)
                    .find(raw)?.groupValues?.getOrNull(1)?.toLongOrNull()?.coerceIn(1L, 60L) ?: 15L
                attempt++
                try {
                    Thread.sleep(retryAfter * 1000L)
                } catch (interrupted: InterruptedException) {
                    Thread.currentThread().interrupt()
                    throw IllegalStateException("Preview retry was cancelled. Your project is safe.", interrupted)
                }
            }
        }
    }

    private fun readablePreviewError(error: Exception, fallback: String): String {
        val raw = error.message.orEmpty()
        if (raw.contains("Provider diagnostics:", ignoreCase = true)) {
            return raw.take(1800)
        }
        if (raw.contains("OPENVERSE_RATE_LIMITED") || raw.contains("OPENVERSE_SEARCH_FAILED_429")) {
            val wait = Regex("Retry after (\\d+) seconds", RegexOption.IGNORE_CASE)
                .find(raw)?.groupValues?.getOrNull(1)?.toIntOrNull()?.coerceIn(1, 300) ?: 60
            return "Free image search is temporarily busy. Please wait about $wait seconds, then retry Preview. Your project is safe."
        }
        return raw.ifBlank { fallback }
    }

    private fun appendVisualCredits(output: JSONObject, assets: JSONArray) {
        val credits = (0 until assets.length()).mapNotNull { index ->
            assets.optJSONObject(index)?.optString("attributionText")?.takeIf { !it.isNullOrBlank() }
        }.distinct().map { it.take(360) }
        if (credits.isNotEmpty()) {
            val existing = output.optString("description").trim()
            if (!existing.contains("Visual credits (")) {
                val providers = (0 until assets.length()).mapNotNull { index ->
                    assets.optJSONObject(index)?.optString("provider")?.takeIf { it.isNotBlank() }
                }.distinct()
                val sourceLabel = providers.joinToString(" + ").ifBlank { "Licensed media" }
                val pixabayReviewRequired = (0 until assets.length()).any { index ->
                    assets.optJSONObject(index)?.optBoolean("rightsReviewRequired", false) == true
                }
                val reviewWarning = if (pixabayReviewRequired)
                    "Before publishing, review visible trademarks, recognizable people, and other third-party rights in Pixabay images. The Pixabay Content License does not clear those separate rights."
                else ""
                if (pixabayReviewRequired) {
                    output.put("mediaRightsReviewRequired", true)
                    output.put("mediaRightsReviewMessage", reviewWarning.trim())
                }
                val creditBlock = "Visual credits ($sourceLabel):\\n" + credits.joinToString("\\n")
                val mainText = existing.take((4400 - creditBlock.length - 2).coerceAtLeast(0))
                output.put("description", (mainText + "\n\n" + creditBlock).trim())
            }
        }
    }

    private data class NarrationResult(
        val sceneDurationsMs: List<Long>,
        val totalDurationMs: Long,
        val message: String
    )

    private fun synthesize(parts: List<String>, files: List<File>, language: String): NarrationResult {
        val chunks = parts.chunked(3)
        require(parts.size in 8..18 && files.size == chunks.size && chunks.size <= 6) {
            "Long-video narration must be split into no more than six quota-conscious chunks."
        }
        val sceneDurations = ArrayList<Long>(parts.size)
        var totalDurationMs = 0L
        chunks.forEachIndexed { chunkIndex, chunk ->
            val text = chunk.joinToString("\n\n").trim()
            require(text.isNotBlank() && text.length <= 5000) {
                "Narration chunk ${chunkIndex + 1} is empty or exceeds the supported length."
            }
            val audio = api.generateNarration(
                text,
                "Charon",
                "Natural, warm documentary storyteller. Fluent native-language delivery, varied emphasis, clear diction, measured conversational pace, natural pauses, never flat or robotic.",
                language
            )
            FileOutputStream(files[chunkIndex]).use { it.write(audio) }
            val chunkDurationMs = mediaDuration(files[chunkIndex])
            require(files[chunkIndex].length() > 1024 && chunkDurationMs >= 15_000L) {
                "Gemini narration audio is missing or too short in chunk ${chunkIndex + 1}."
            }
            val wordCounts = chunk.map { it.split(Regex("\\s+")).count(String::isNotBlank) }
            val totalWords = wordCounts.sum()
            require(totalWords > 0) { "Narration chunk ${chunkIndex + 1} contains no spoken words." }
            var assignedMs = 0L
            wordCounts.forEachIndexed { sceneIndex, words ->
                val duration = if (sceneIndex == wordCounts.lastIndex) chunkDurationMs - assignedMs
                    else (chunkDurationMs * words.toLong() / totalWords.toLong())
                require(duration >= 5_000L) { "A narrated scene is too short to carry its visual story." }
                sceneDurations += duration
                assignedMs += duration
            }
            OriginalMusicBed.mixInPlace(
                files[chunkIndex],
                startOffsetMs = totalDurationMs,
                fadeInEnabled = chunkIndex == 0,
                fadeOutEnabled = chunkIndex == chunks.lastIndex
            )
            totalDurationMs += chunkDurationMs
        }
        require(sceneDurations.size == parts.size && sceneDurations.sum() == totalDurationMs) {
            "Narration-to-scene timing could not be synchronized."
        }
        return NarrationResult(
            sceneDurations,
            totalDurationMs,
            "Gemini 3.8 Flash TTS generated continuous narration in ${chunks.size} quota-conscious audio chunks."
        )
    }

    @OptIn(UnstableApi::class)
    private fun export(images: List<File>, audio: List<File>, sceneDurationsMs: List<Long>, target: Long, output: File, done: (File?, String) -> Unit) {
        // Media3 Transformer is bound to the looper used to construct it.
        // Long-video preparation and Gemini narration run off-main, so create,
        // configure and start Transformer on the application main thread.
        main.post {
            try {
                require(images.isNotEmpty() && images.size == sceneDurationsMs.size) {
                    "Long-video scenes and narration timings do not match."
                }
                require(audio.isNotEmpty() && audio.all { it.isFile && it.length() > 1024L }) {
                    "Narration audio chunks are missing before video export."
                }
                val videoItems = images.mapIndexed { i, file ->
                    val item = MediaItem.Builder()
                        .setUri(Uri.fromFile(file))
                        .setImageDurationMs(sceneDurationsMs[i])
                        .build()
                    EditedMediaItem.Builder(item)
                        .setFrameRate(30)
                        .setEffects(Effects(emptyList(), listOf(CinematicMotionEffect.create(sceneDurationsMs[i], i))))
                        .build()
                }
                val audioItems = audio.map { file ->
                    EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(file))).build()
                }
                val composition = Composition.Builder(
                    listOf(
                        EditedMediaItemSequence.withVideoFrom(videoItems),
                        EditedMediaItemSequence.withAudioFrom(audioItems)
                    )
                ).build()
                val transformer = Transformer.Builder(app)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .setEncoderFactory(
                        DefaultEncoderFactory.Builder(app)
                            .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(600_000).build())
                            .build()
                    )
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, result: ExportResult) {
                            if (verify(output)) {
                                done(output, "Verified landscape MP4 with Gemini narration, scene captions and " + images.size + " distinct licensed photographs.")
                            } else {
                                output.delete()
                                done(null, "Long-video export failed duration, audio/video or 16:9 verification.")
                            }
                        }

                        override fun onError(composition: Composition, result: ExportResult, error: ExportException) {
                            output.delete()
                            done(null, "Long-video rendering failed: " + (error.message ?: "device encoder error"))
                        }
                    })
                    .build()
                transformer.start(composition, output.absolutePath)
            } catch (e: Exception) {
                output.delete()
                done(null, e.message ?: "Long-video export failed.")
            }
        }
    }

    private fun verify(file: File): Boolean = try {
        if (!file.isFile || file.length() < 300_000L) false else {
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(file.absolutePath)
                val duration = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                val audio = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                val video = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                val width = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
                val height = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
                val aspectRatio = if (height > 0) width.toDouble() / height.toDouble() else 0.0
                duration in 300_000L..600_000L && audio && video &&
                    aspectRatio in 1.75..1.82 && width >= 1280 && height >= 720
            } finally { r.release() }
        }
    } catch (_: Exception) { false }

    private fun mediaDuration(file: File): Long {
        val r = MediaMetadataRetriever()
        return try { r.setDataSource(file.absolutePath); r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L }
        finally { r.release() }
    }

    private fun makeScene(title: String, caption: String, visual: String, index: Int): Bitmap {
        val w = 1920; val h = 1080
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val palette = arrayOf(
            intArrayOf(0xFF10213D.toInt(), 0xFF3B477D.toInt()), intArrayOf(0xFF073B4C.toInt(), 0xFF167D9A.toInt()),
            intArrayOf(0xFF34213D.toInt(), 0xFF8D4E73.toInt()), intArrayOf(0xFF183A37.toInt(), 0xFF39785D.toInt()),
            intArrayOf(0xFF252B48.toInt(), 0xFF6A5B9A.toInt())
        )
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.shader = LinearGradient(0f, 0f, w.toFloat(), h.toFloat(), palette[index % palette.size][0], palette[index % palette.size][1], Shader.TileMode.CLAMP)
        canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), p); p.shader = null
        SceneArtwork.draw(canvas, w, h, visual, index)
        p.color = 0x44FFFFFF; canvas.drawRoundRect(RectF(100f, 150f, 1820f, 930f), 48f, 48f, p)
        p.color = -1; p.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD); p.textSize = 38f
        p.textSize = 68f; drawLines(canvas, title, 160f, 350f, 1580f, p, 82f, 2)
        p.color = 0xFFFFD166.toInt(); p.textSize = 56f; drawLines(canvas, caption, 160f, 600f, 1580f, p, 68f, 3)
        p.color = 0xFFE6EAF5.toInt(); p.textSize = 32f; drawLines(canvas, visual, 160f, 820f, 1580f, p, 44f, 2)
        return bitmap
    }

    private fun drawLines(canvas: Canvas, text: String, x: Float, start: Float, max: Float, p: Paint, lineHeight: Float, limit: Int) {
        var line = ""; var y = start; var count = 0
        for (word in text.split(Regex("\\s+"))) {
            val next = if (line.isEmpty()) word else line + " " + word
            if (p.measureText(next) > max && line.isNotEmpty()) {
                canvas.drawText(line, x, y, p); y += lineHeight; count++; line = word
                if (count >= limit) break
            } else line = next
        }
        if (count < limit && line.isNotBlank()) canvas.drawText(line, x, y, p)
    }
}
