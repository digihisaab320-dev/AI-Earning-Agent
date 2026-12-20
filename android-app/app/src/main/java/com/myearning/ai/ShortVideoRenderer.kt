package com.myearning.ai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor

class ShortVideoRenderer(context: Context, private val api: AgentApiClient) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    fun render(artifact: JSONObject, callback: (File?, String) -> Unit) {
        try {
            val output = artifact.optJSONObject("output") ?: error("Short artifact is missing.")
            val title = output.optString("title").ifBlank { "Daily Knowledge Short" }
            val script = output.optString("script")
            val language = output.optString("language", "English")
            val voiceLocale = when (language) {
                "Urdu" -> Locale.forLanguageTag("ur-PK")
                "Hindi" -> Locale.forLanguageTag("hi-IN")
                else -> Locale.US
            }
            val scenes = output.optJSONArray("scenes") ?: error("Scene plan is missing.")
            require(scenes.length() == 5) { "Exactly five scenes are required." }
            val sceneData = (0 until scenes.length()).map { scenes.getJSONObject(it) }
            val seconds = sceneData.map { it.optInt("seconds") }
            require(sceneData.all { it.optString("caption").isNotBlank() && it.optString("visualBrief").isNotBlank() }) {
                "Every scene needs a caption and visual description."
            }
            val targetDurationMs = seconds.sum() * 1000L
            require(seconds.all { it > 0 } && seconds.sum() in 5..39) { "Short scene timing must total between 5 and 39 seconds." }
            val scriptWords = script.trim().split(Regex("\\s+")).filter { it.isNotBlank() }.size
            val minimumWords = ceil(seconds.sum() * 1.5).toInt()
            val maximumWords = floor(seconds.sum() * 3.2).toInt()
            require(scriptWords in minimumWords..maximumWords) { "Script must contain $minimumWords–$maximumWords words for the selected Short duration." }

            val dir = File(app.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: app.filesDir, "MyEarningShorts").apply { mkdirs() }
            val jobSuffix = artifact.optString("jobId").filter { it.isLetterOrDigit() || it == '-' || it == '_' }.take(12).ifBlank { System.currentTimeMillis().toString() }
            val audioFile = File(dir, "narration_${jobSuffix}.wav")
            val videoFile = File(dir, "MyEarning_Short_Cinematic_${jobSuffix}.mp4")
            val cached = savedResult(app, artifact.optString("jobId"))
            val cachedFile = cached?.optString("filePath").orEmpty().takeIf { it.isNotBlank() }?.let(::File)
            val cachedAssets = cached?.optJSONArray("mediaAssets")
            val cachedDescription = cached?.optString("description").orEmpty()
            if (cached?.optString("status") == "complete" && cachedFile?.isFile == true &&
                isValidShortFile(cachedFile) && cachedAssets?.length() == 5 &&
                cachedDescription.contains("Visual credits (")) {
                output.put("description", cachedDescription)
                output.put("mediaAssets", cachedAssets)
                output.put("visualsReady", true)
                callback(cachedFile, "Previously rendered Short restored from saved preview; no narration or visual regeneration was needed.")
                return
            }
            if (videoFile.exists()) {
                val mediaIsValid = try {
                    MediaMetadataRetriever().run {
                        try {
                            setDataSource(videoFile.absolutePath)
                            val duration = extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                            val hasVideo = extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                            val hasAudio = extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                            videoFile.length() > 100_000L && duration in 5_000L..39_999L && hasVideo && hasAudio
                        } finally { release() }
                    }
                } catch (_: Exception) {
                    false
                }
                if (mediaIsValid && output.optJSONArray("mediaAssets")?.length() == 5 && output.optString("description").contains("Visual credits (")) {
                    callback(videoFile, "Previously rendered Short under 40 seconds with video and narration audio is ready.")
                    return
                }
                // Never reuse a partial, silent, or malformed export for an approved job.
                videoFile.delete()
                audioFile.delete()
            }
            val visualResponse = findSceneVisualsWithRetry(
                sceneData.map { it.optString("visualBrief") },
                output.optJSONObject("characterBible")?.optString("description")
            )
            val visualAssets = visualResponse.optJSONArray("assets") ?: JSONArray()
            require(visualResponse.optBoolean("ready") && visualAssets.length() == sceneData.size) {
                "Distinct licensed photo visuals could not be found for every Short scene. Video remains blocked instead of using generic icons or text cards."
            }
            val visualRights = MediaLicenseGate.validate(visualAssets)
            require(visualRights.accepted) { visualRights.message }
            output.put("mediaAssets", visualAssets)
            output.put("visualsReady", true)
            appendVisualCredits(output, visualAssets)
            val imageFiles = (0 until scenes.length()).map { index ->
                val scene = scenes.getJSONObject(index)
                val asset = visualAssets.getJSONObject(index)
                val sourceFile = File(dir, "scene_source_${jobSuffix}_${index}.img")
                val file = File(dir, "scene_photo_${jobSuffix}_${index}.jpg")
                api.downloadSceneVisual(asset.optString("imageUrl"), sourceFile)
                val source = BitmapFactory.decodeFile(sourceFile.absolutePath)
                    ?: error("Licensed photo for scene ${index + 1} could not be decoded.")
                val bitmap = try {
                    CinematicPhotoFrame.render(source, title, scene.optString("caption"), 1080, 1920, index)
                } finally {
                    source.recycle()
                    sourceFile.delete()
                }
                val compressed = try { FileOutputStream(file).use { stream -> bitmap.compress(Bitmap.CompressFormat.JPEG, 92, stream) } } finally { bitmap.recycle() }
                require(compressed && file.length() > 20_000L) { "Photo scene ${index + 1} could not be saved at publish quality." }
                file
            }
            synthesize(script, audioFile, videoFile, imageFiles, seconds, targetDurationMs, voiceLocale, language, artifact.optString("jobId"), output, callback)
        } catch (e: Exception) {
            callback(null, readablePreviewError(e))
        }
    }

    private fun findSceneVisualsWithRetry(briefs: List<String>, characterDescription: String?): JSONObject {
        var attempt = 0
        while (true) {
            try {
                return api.findSceneVisuals(briefs, characterDescription)
            } catch (error: Exception) {
                val raw = error.message.orEmpty()
                val isRateLimited = raw.contains("OPENVERSE_RATE_LIMITED", ignoreCase = true) ||
                    raw.contains("OPENVERSE_SEARCH_FAILED_429", ignoreCase = true) ||
                    raw.contains("PIXABAY_RATE_LIMITED", ignoreCase = true) ||
                    raw.contains("PIXABAY_SEARCH_FAILED_429", ignoreCase = true) ||
                    Regex("HTTP\\s*429", RegexOption.IGNORE_CASE).containsMatchIn(raw)
                if (!isRateLimited || attempt >= 1) throw error
                val retryAfter = Regex("Retry after (\\d+) seconds", RegexOption.IGNORE_CASE)
                    .find(raw)?.groupValues?.getOrNull(1)?.toLongOrNull()
                    ?.coerceIn(1L, 60L) ?: 15L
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

    private fun readablePreviewError(error: Exception): String {
        val raw = error.message.orEmpty()
        if (raw.contains("OPENVERSE_RATE_LIMITED") || raw.contains("OPENVERSE_SEARCH_FAILED_429")) {
            val wait = Regex("Retry after (\\d+) seconds", RegexOption.IGNORE_CASE)
                .find(raw)?.groupValues?.getOrNull(1)?.toIntOrNull()?.coerceIn(1, 300) ?: 60
            return "Free image search is temporarily busy. Please wait about $wait seconds, then retry Preview. Your project is safe."
        }
        return raw.ifBlank { "Could not prepare a Short." }
    }

    private fun synthesize(script: String, audioFile: File, videoFile: File, images: List<File>, seconds: List<Int>, targetDurationMs: Long, voiceLocale: Locale, voiceLanguage: String, jobId: String, outputMetadata: JSONObject, callback: (File?, String) -> Unit) {
        try {
            val audio = api.generateNarration(
                script,
                "Aoede",
                "Natural, warm, engaging storyteller. Conversational native-language delivery, varied emphasis, clear diction, lively but unhurried pacing, with short natural pauses.",
                voiceLanguage
            )
            FileOutputStream(audioFile).use { it.write(audio) }
            val duration = MediaMetadataRetriever().run {
                try {
                    setDataSource(audioFile.absolutePath)
                    extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                } finally { release() }
            }
            if (duration < 5_000L || duration >= 40_000L) {
                error("$voiceLanguage Gemini narration is ${duration / 1000.0}s. A Short must fit between 5 and 39 seconds; regenerate a shorter script.")
            }
            OriginalMusicBed.mixInPlace(audioFile)
            val fittedSeconds = fitSceneDurations(seconds, ceil(duration / 1000.0).toInt())
            val fittedDurationMs = fittedSeconds.sum() * 1000L
            exportVideo(audioFile, videoFile, images, fittedSeconds, fittedDurationMs) { file, result ->
                cleanup(audioFile, images)
                if (file == null) {
                    videoFile.delete()
                } else {
                    saveResult(app, jobId, file, outputMetadata)
                }
                callback(file, result + " Gemini 3.8 Flash TTS expressive narration with original ambient music.")
            }
        } catch (e: Exception) {
            cleanup(audioFile, images)
            videoFile.delete()
            callback(null, "Gemini narration could not be generated or validated: " + (e.message ?: "unknown TTS error"))
        }
    }

    @OptIn(UnstableApi::class)
    private fun exportVideo(audio: File, output: File, images: List<File>, seconds: List<Int>, targetDurationMs: Long, callback: (File?, String) -> Unit) {
        // Media3 Transformer is thread-confined to the application looper.
        // All construction, listener delivery and start/stop interactions must
        // therefore happen on the main thread, even when narration/render prep
        // was performed by the background preview executor.
        main.post {
            try {
                require(images.size == seconds.size && images.isNotEmpty()) { "Video scenes and timings do not match." }
                val videoItems = images.mapIndexed { index, file ->
                    val item = MediaItem.Builder().setUri(Uri.fromFile(file)).setImageDurationMs(seconds[index] * 1000L).build()
                    EditedMediaItem.Builder(item)
                        .setFrameRate(30)
                        .setEffects(Effects(emptyList(), listOf(CinematicMotionEffect.create(seconds[index] * 1000L, index))))
                        .build()
                }
                val videoSequence = EditedMediaItemSequence.withVideoFrom(videoItems)
                val audioMediaItem = MediaItem.Builder()
                    .setUri(Uri.fromFile(audio))
                    .setClippingConfiguration(
                        MediaItem.ClippingConfiguration.Builder()
                            .setEndPositionMs(targetDurationMs)
                            .build()
                    )
                    .build()
                val audioItem = EditedMediaItem.Builder(audioMediaItem).build()
                val audioSequence = EditedMediaItemSequence.withAudioFrom(listOf(audioItem))
                val composition = Composition.Builder(listOf(videoSequence, audioSequence)).build()
                val transformer = Transformer.Builder(app)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            try {
                                val retriever = MediaMetadataRetriever()
                                val duration: Long
                                val hasAudio: Boolean
                                val hasVideo: Boolean
                                try {
                                    retriever.setDataSource(output.absolutePath)
                                    duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                                    hasAudio = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                                    hasVideo = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                                } finally {
                                    retriever.release()
                                }
                                if (!output.exists() || output.length() < 100_000L) {
                                    output.delete()
                                    callback(null, "Rendered MP4 is unexpectedly small or empty.")
                                } else if (duration !in (targetDurationMs - 500L)..(targetDurationMs + 500L) || duration >= 40_000L) {
                                    output.delete()
                                    callback(null, "Rendered video duration was ${duration}ms; it must match the selected scene timing and stay under 40 seconds.")
                                } else if (!hasAudio || !hasVideo) {
                                    output.delete()
                                    callback(null, "Rendered MP4 is missing its narration audio or video track.")
                                } else callback(output, "Verified MP4 under 40 seconds with Gemini narration, scene captions and five distinct licensed photographs.")
                            } catch (e: Exception) {
                                output.delete()
                                callback(null, e.message ?: "Could not verify exported video.")
                            }
                        }

                        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                            output.delete()
                            callback(null, "Video rendering failed: " + (exportException.message ?: "device encoder error"))
                        }
                    }).build()
                transformer.start(composition, output.absolutePath)
            } catch (e: Exception) {
                output.delete()
                callback(null, e.message ?: "Video rendering could not start.")
            }
        }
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

    private fun fitSceneDurations(original: List<Int>, targetSeconds: Int): List<Int> {
        require(original.size == 5 && original.all { it > 0 }) { "Five valid scene durations are required." }
        require(targetSeconds in original.size..39) { "Narration must fit within a 5–39 second Short." }
        val distributable = targetSeconds - original.size
        val total = original.sum().toDouble()
        val exact = original.map { it.toDouble() / total * distributable }
        val allocated = exact.map { floor(it).toInt() + 1 }.toMutableList()
        var remaining = targetSeconds - allocated.sum()
        val priority = exact.indices.sortedByDescending { exact[it] - floor(exact[it]) }
        var index = 0
        while (remaining > 0) {
            allocated[priority[index % priority.size]] += 1
            remaining--
            index++
        }
        return allocated
    }

    private fun cleanup(audio: File, images: List<File>) { audio.delete(); images.forEach { it.delete() } }

    private fun renderScene(title: String, caption: String, visual: String, index: Int): Bitmap {
        val width = 1080
        val height = 1920
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val colors = arrayOf(
            intArrayOf(0xFF111C3A.toInt(), 0xFF3A2B75.toInt()),
            intArrayOf(0xFF073B4C.toInt(), 0xFF118AB2.toInt()),
            intArrayOf(0xFF34213D.toInt(), 0xFF8D4E73.toInt()),
            intArrayOf(0xFF183A37.toInt(), 0xFF2F6B54.toInt()),
            intArrayOf(0xFF252B48.toInt(), 0xFF5B4B8A.toInt())
        )
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.shader = LinearGradient(0f, 0f, width.toFloat(), height.toFloat(), colors[index % colors.size][0], colors[index % colors.size][1], Shader.TileMode.CLAMP)
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
        paint.shader = null
        SceneArtwork.draw(canvas, width, height, visual, index)
        paint.color = 0x22FFFFFF
        for (i in 0..5) canvas.drawCircle(120f + i * 190f, 260f + (i % 2) * 120f, 55f + (i % 3) * 22f, paint)
        paint.color = 0x44FFFFFF
        canvas.drawRoundRect(RectF(70f, 390f, 1010f, 1510f), 48f, 48f, paint)
        paint.color = 0xFFFFFFFF.toInt()
        paint.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        paint.textSize = 38f
        canvas.drawText("MYEARNING AI  •  KNOWLEDGE SHORT", 80f, 125f, paint)
        paint.textSize = 56f
        drawWrapped(canvas, title, 90f, 570f, 900f, paint, 66f, 3)
        paint.color = 0xFFFFD166.toInt()
        paint.textSize = 58f
        drawWrapped(canvas, caption, 90f, 1000f, 900f, paint, 74f, 5)
        paint.color = 0xFFE6EAF5.toInt()
        paint.textSize = 31f
        drawWrapped(canvas, visual, 90f, 1450f, 900f, paint, 42f, 4)
        paint.color = 0xCCFFFFFF.toInt()
        paint.textSize = 28f
        canvas.drawText("Follow for more useful ideas", 90f, 1800f, paint)
        return bitmap
    }

    private fun drawWrapped(canvas: Canvas, text: String, x: Float, startY: Float, maxWidth: Float, paint: Paint, lineHeight: Float, maxLines: Int) {
        val words = text.replace("\n", " ").split(Regex("\\s+"))
        var line = ""
        var y = startY
        var count = 0
        for (word in words) {
            val candidate = if (line.isEmpty()) word else "$line $word"
            if (paint.measureText(candidate) > maxWidth && line.isNotEmpty()) {
                canvas.drawText(line, x, y, paint)
                y += lineHeight
                count++
                line = word
                if (count >= maxLines) break
            } else line = candidate
        }
        if (count < maxLines && line.isNotBlank()) canvas.drawText(line, x, y, paint)
    }
    private fun isValidShortFile(file: File): Boolean = try {
        MediaMetadataRetriever().run {
            try {
                setDataSource(file.absolutePath)
                val duration = extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                val hasVideo = extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                val hasAudio = extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                file.length() > 100_000L && duration in 5_000L..39_999L && hasVideo && hasAudio
            } finally { release() }
        }
    } catch (_: Exception) { false }

    companion object {
        private const val PREVIEW_PREFS = "short_video_preview_state"
        private const val RESULT_PREFIX = "result_"

        fun savedResult(context: Context, jobId: String): JSONObject? {
            if (jobId.isBlank()) return null
            val raw = context.getSharedPreferences(PREVIEW_PREFS, Context.MODE_PRIVATE)
                .getString(RESULT_PREFIX + jobId, null) ?: return null
            return try { JSONObject(raw) } catch (_: Exception) { null }
        }

        private fun saveResult(context: Context, jobId: String, file: File, output: JSONObject) {
            if (jobId.isBlank()) return
            val assets = output.optJSONArray("mediaAssets") ?: return
            val description = output.optString("description")
            if (assets.length() != 5 || !description.contains("Visual credits (")) return
            val result = JSONObject()
                .put("status", "complete")
                .put("filePath", file.absolutePath)
                .put("description", description)
                .put("mediaAssets", assets)
            context.getSharedPreferences(PREVIEW_PREFS, Context.MODE_PRIVATE)
                .edit().putString(RESULT_PREFIX + jobId, result.toString()).apply()
        }
    }

}
