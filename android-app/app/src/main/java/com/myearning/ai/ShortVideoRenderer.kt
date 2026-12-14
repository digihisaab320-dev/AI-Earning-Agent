package com.myearning.ai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextDirectionHeuristics
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale

class ShortVideoRenderer(context: Context) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    fun render(artifact: JSONObject, callback: (File?, String) -> Unit) {
        try {
            val output = artifact.optJSONObject("output") ?: error("Short artifact is missing.")
            val title = output.optString("title").ifBlank { "Daily Knowledge Short" }
            val script = output.optString("script")
            val scenes = output.optJSONArray("scenes") ?: error("Scene plan is missing.")
            require(scenes.length() == 5) { "Exactly five scenes are required." }
            val sceneData = (0 until scenes.length()).map { scenes.getJSONObject(it) }
            val seconds = sceneData.map { it.optInt("seconds") }
            require(sceneData.all { it.optString("caption").isNotBlank() && it.optString("visualBrief").isNotBlank() }) {
                "Every scene needs a caption and visual description."
            }
            val targetDurationSeconds = output.optInt("targetDurationSeconds", seconds.sum())
            require(seconds.all { it > 0 } && targetDurationSeconds in 5..39 && seconds.sum() == targetDurationSeconds) {
                "Short scene timing must match the saved duration between 5 and 39 seconds."
            }
            val targetDurationMs = targetDurationSeconds * 1000L
            val languageCode = output.optString("language", "en").let { if (it in setOf("en", "hi", "ur")) it else "en" }
            val scriptWords = script.trim().split(Regex("\\s+")).size
            require(scriptWords in maxOf(10, (targetDurationSeconds * 0.8).toInt())..minOf(95, targetDurationSeconds * 3)) {
                "Script length does not fit the saved Short duration."
            }

            val dir = File(app.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: app.filesDir, "MyEarningShorts").apply { mkdirs() }
            val jobSuffix = artifact.optString("jobId").filter { it.isLetterOrDigit() || it == '-' || it == '_' }.take(12).ifBlank { System.currentTimeMillis().toString() }
            val audioFile = File(dir, "narration_${jobSuffix}.wav")
            val videoFile = File(dir, "MyEarning_Short_${jobSuffix}.mp4")
            if (videoFile.exists()) {
                val mediaIsValid = try {
                    MediaMetadataRetriever().run {
                        try {
                            setDataSource(videoFile.absolutePath)
                            val duration = extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                            val hasVideo = extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                            val hasAudio = extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                            videoFile.length() > 100_000L && duration in (targetDurationMs - 500L)..(targetDurationMs + 500L) && duration < 40_000L && hasVideo && hasAudio
                        } finally { release() }
                    }
                } catch (_: Exception) {
                    false
                }
                if (mediaIsValid) {
                    callback(videoFile, "Previously rendered Short under 40 seconds with video and narration audio is ready.")
                    return
                }
                // Never reuse a partial, silent, or malformed export for an approved job.
                videoFile.delete()
                audioFile.delete()
            }
            val imageFiles = (0 until scenes.length()).map { index ->
                val scene = scenes.getJSONObject(index)
                val file = File(dir, "scene_${System.currentTimeMillis()}_${index}.png")
                val bitmap = renderScene(title, scene.optString("caption"), scene.optString("visualBrief"), index, languageCode)
                FileOutputStream(file).use { stream -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream) }
                bitmap.recycle()
                file
            }
            synthesize(script, audioFile, videoFile, imageFiles, seconds, targetDurationMs, languageCode, callback)
        } catch (e: Exception) {
            callback(null, e.message ?: "Could not prepare Short video.")
        }
    }

    private fun synthesize(script: String, audioFile: File, videoFile: File, images: List<File>, seconds: List<Int>, targetDurationMs: Long, languageCode: String, callback: (File?, String) -> Unit) {
        lateinit var tts: TextToSpeech
        tts = TextToSpeech(app) { status ->
            if (status != TextToSpeech.SUCCESS) {
                main.post { cleanup(audioFile, images); callback(null, "Text-to-speech is unavailable on this device.") }
                tts.shutdown()
                return@TextToSpeech
            }
            val locale = when (languageCode) {
                "hi" -> Locale.forLanguageTag("hi-IN")
                "ur" -> Locale.forLanguageTag("ur-PK")
                else -> Locale.US
            }
            val language = tts.setLanguage(locale)
            if (language == TextToSpeech.LANG_MISSING_DATA || language == TextToSpeech.LANG_NOT_SUPPORTED) {
                main.post { cleanup(audioFile, images); callback(null, "The selected language voice is not installed. Install its Android text-to-speech voice and retry.") }
                tts.shutdown()
                return@TextToSpeech
            }
            tts.setSpeechRate(1.08f)
            tts.setPitch(1.0f)
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) = Unit
                override fun onDone(utteranceId: String) {
                    main.post {
                        try {
                            if (!audioFile.exists() || audioFile.length() < 1024) error("Narration audio was not created.")
                            val duration = MediaMetadataRetriever().run {
                                setDataSource(audioFile.absolutePath)
                                val value = extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                                release()
                                value
                            }
                            if (duration !in (targetDurationMs - 2000L).coerceAtLeast(3000L)..(targetDurationMs + 1000L)) error("Narration duration does not fit the selected Short length. Regenerate the script or check the installed language voice.")
                            exportVideo(audioFile, videoFile, images, seconds, targetDurationMs) { file, result -> cleanup(audioFile, images); callback(file, result) }
                        } catch (e: Exception) { cleanup(audioFile, images); callback(null, e.message ?: "Narration validation failed.") }
                        finally { tts.shutdown() }
                    }
                }
                override fun onError(utteranceId: String) {
                    main.post { cleanup(audioFile, images); callback(null, "Device text-to-speech failed while creating narration."); tts.shutdown() }
                }
            })
            val result = tts.synthesizeToFile(script, Bundle(), audioFile, "myearning_short_narration")
            if (result == TextToSpeech.ERROR) {
                main.post { cleanup(audioFile, images); callback(null, "Could not start narration synthesis in the selected language."); tts.shutdown() }
            }
        }
    }

    @OptIn(UnstableApi::class)
    private fun exportVideo(audio: File, output: File, images: List<File>, seconds: List<Int>, targetDurationMs: Long, callback: (File?, String) -> Unit) {
        try {
            val videoItems = images.mapIndexed { index, file ->
                val item = MediaItem.Builder().setUri(Uri.fromFile(file)).setImageDurationMs(seconds[index] * 1000L).build()
                EditedMediaItem.Builder(item).setFrameRate(30).build()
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
                            retriever.setDataSource(output.absolutePath)
                            val duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                            val hasAudio = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                            val hasVideo = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                            retriever.release()
                            if (!output.exists() || output.length() < 100_000L) {
                                output.delete()
                                callback(null, "Rendered MP4 is unexpectedly small or empty.")
                            } else if (duration !in (targetDurationMs - 500L)..(targetDurationMs + 500L) || duration >= 40_000L) {
                                output.delete()
                                callback(null, "Rendered video duration was ${duration}ms; it must match the selected scene timing and stay under 40 seconds.")
                            } else if (!hasAudio || !hasVideo) {
                                output.delete()
                                callback(null, "Rendered MP4 is missing its narration audio or video track.")
                            } else callback(output, "Verified MP4 under 40 seconds with an audio track and five visual scenes.")
                        } catch (e: Exception) { output.delete(); callback(null, e.message ?: "Could not verify exported video.") }
                    }
                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                        output.delete(); callback(null, "Video rendering failed: " + (exportException.message ?: "device encoder error"))
                    }
                }).build()
            transformer.start(composition, output.absolutePath)
        } catch (e: Exception) { output.delete(); callback(null, e.message ?: "Video rendering could not start.") }
    }

    private fun cleanup(audio: File, images: List<File>) { audio.delete(); images.forEach { it.delete() } }

    private fun renderScene(title: String, caption: String, visual: String, index: Int, languageCode: String): Bitmap {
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
        paint.color = 0x22FFFFFF
        for (i in 0..5) canvas.drawCircle(120f + i * 190f, 260f + (i % 2) * 120f, 55f + (i % 3) * 22f, paint)
        paint.color = 0x44FFFFFF
        canvas.drawRoundRect(RectF(70f, 390f, 1010f, 1510f), 48f, 48f, paint)
        paint.color = 0xFFFFFFFF.toInt()
        paint.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        paint.textSize = 38f
        canvas.drawText("MYEARNING AI  •  KNOWLEDGE SHORT", 80f, 125f, paint)
        paint.textSize = 30f
        canvas.drawText("SCENE ${index + 1} / 5", 82f, 205f, paint)
        paint.textSize = 56f
        drawWrapped(canvas, title, 90f, 570f, 900f, paint, 66f, 3, languageCode)
        paint.color = 0xFFFFD166.toInt()
        paint.textSize = 58f
        drawWrapped(canvas, caption, 90f, 1000f, 900f, paint, 74f, 5, languageCode)
        paint.color = 0xFFE6EAF5.toInt()
        paint.textSize = 31f
        drawWrapped(canvas, visual, 90f, 1450f, 900f, paint, 42f, 4, languageCode)
        paint.color = 0xCCFFFFFF.toInt()
        paint.textSize = 28f
        canvas.drawText("Follow for more useful ideas", 90f, 1800f, paint)
        return bitmap
    }

    private fun drawWrapped(
        canvas: Canvas, text: String, x: Float, startY: Float, maxWidth: Float,
        paint: Paint, lineHeight: Float, maxLines: Int, languageCode: String
    ) {
        val content = text.replace("\\n", " ").trim()
        if (content.isEmpty()) return
        val textPaint = TextPaint(paint).apply { isSubpixelText = true }
        val direction = if (languageCode == "ur") TextDirectionHeuristics.RTL else TextDirectionHeuristics.FIRSTSTRONG_LTR
        val layout = StaticLayout.Builder.obtain(content, 0, content.length, textPaint, maxWidth.toInt())
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setTextDirection(direction)
            .setIncludePad(false)
            .setMaxLines(maxLines)
            .build()
        canvas.save()
        canvas.translate(x, startY - textPaint.textSize)
        layout.draw(canvas)
        canvas.restore()
    }
}
