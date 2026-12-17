package com.myearning.ai

import android.content.Context
import android.graphics.Bitmap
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
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor

class ShortVideoRenderer(context: Context) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())

    fun render(artifact: JSONObject, callback: (File?, String) -> Unit) {
        try {
            val output = artifact.optJSONObject("output") ?: error("Short artifact is missing.")
            val mediaRights = MediaLicenseGate.validateArtifact(output)
            require(mediaRights.accepted) { mediaRights.message }
            require((output.optJSONArray("mediaAssets")?.length() ?: 0) == 0) {
                "This renderer currently uses original illustrations only; third-party footage ingestion is not enabled."
            }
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
            val videoFile = File(dir, "MyEarning_Short_${jobSuffix}.mp4")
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
                val bitmap = renderScene(title, scene.optString("caption"), scene.optString("visualBrief"), index)
                FileOutputStream(file).use { stream -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream) }
                bitmap.recycle()
                file
            }
            synthesize(script, audioFile, videoFile, imageFiles, seconds, targetDurationMs, voiceLocale, language, callback)
        } catch (e: Exception) {
            callback(null, e.message ?: "Could not prepare Short video.")
        }
    }

    private fun synthesize(script: String, audioFile: File, videoFile: File, images: List<File>, seconds: List<Int>, targetDurationMs: Long, voiceLocale: Locale, voiceLanguage: String, callback: (File?, String) -> Unit) {
        // Android TTS engines are service-backed; initialize and control them on the main thread.
        main.post {
            var tts: TextToSpeech? = null
            var completed = false
            fun fail(message: String) {
                if (completed) return
                completed = true
                cleanup(audioFile, images)
                tts?.shutdown()
                callback(null, message)
            }

            try {
                tts = TextToSpeech(app) { status ->
                    main.post {
                        val engine = tts
                        if (completed || engine == null) return@post
                        if (status != TextToSpeech.SUCCESS) {
                            fail("Android TTS engine could not initialize (status $status). Check that a text-to-speech engine is enabled in Android Settings.")
                            return@post
                        }

                        try {
                            val languageStatus = engine.setLanguage(voiceLocale)
                            if (languageStatus == TextToSpeech.LANG_MISSING_DATA || languageStatus == TextToSpeech.LANG_NOT_SUPPORTED) {
                                fail("The $voiceLanguage TTS voice is unavailable (language status $languageStatus). Install that language's voice in Android Text-to-speech settings, then retry.")
                                return@post
                            }

                            val voiceSelection = NarrationVoiceQuality.select(engine, voiceLocale)
                            if ((voiceSelection.voice?.quality ?: Voice.QUALITY_LOW) < Voice.QUALITY_HIGH) {
                                fail("A high-quality $voiceLanguage voice is not installed. Install a high-quality voice in Android Text-to-speech settings before generating a publishable Short.")
                                return@post
                            }
                            // A calmer rate reduces the rushed, synthetic impression of the old 1.08x setting.
                            engine.setSpeechRate(0.98f)
                            engine.setPitch(1.0f)
                            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                                override fun onStart(utteranceId: String) = Unit

                                override fun onDone(utteranceId: String) {
                                    main.post {
                                        if (completed) return@post
                                        try {
                                            if (!audioFile.exists() || audioFile.length() < 1024) error("Android TTS reported completion but created no narration audio.")
                                            val duration = MediaMetadataRetriever().run {
                                                try {
                                                    setDataSource(audioFile.absolutePath)
                                                    extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                                                } finally { release() }
                                            }
                                            if (duration < 5_000L || duration >= 40_000L) {
                                                error("$voiceLanguage narration is ${duration / 1000.0}s. A Short must fit between 5 and 39 seconds; regenerate a shorter script.")
                                            }
                                            // Add a quiet, original ambient bed; no external music or paid service is used.
                                            OriginalMusicBed.mixInPlace(audioFile)
                                            // Keep every spoken word: adapt the five visual scene lengths to the actual
                                            // on-device TTS duration instead of rejecting valid Hindi/Urdu voices.
                                            val fittedSeconds = fitSceneDurations(seconds, ceil(duration / 1000.0).toInt())
                                            val fittedDurationMs = fittedSeconds.sum() * 1000L
                                            engine.shutdown()
                                            exportVideo(audioFile, videoFile, images, fittedSeconds, fittedDurationMs) { file, result ->
                                                if (!completed) {
                                                    completed = true
                                                    cleanup(audioFile, images)
                                                    if (file == null) videoFile.delete()
                                                    callback(file, result + " Original ambient music mixed under narration. Voice: " + voiceSelection.description + ".")
                                                }
                                            }
                                        } catch (e: Exception) {
                                            fail(e.message ?: "Narration validation failed.")
                                        }
                                    }
                                }

                                override fun onError(utteranceId: String) {
                                    main.post { fail("Android TTS engine failed while synthesizing $voiceLanguage narration. Check the installed voice and default TTS engine, then retry.") }
                                }

                                override fun onError(utteranceId: String, errorCode: Int) {
                                    main.post { fail("Android TTS synthesis failed (engine error $errorCode) for $voiceLanguage. Check the installed voice and default TTS engine, then retry.") }
                                }
                            })

                            val result = engine.synthesizeToFile(script, Bundle(), audioFile, "myearning_short_narration")
                            if (result == TextToSpeech.ERROR) {
                                fail("Android could not start $voiceLanguage narration synthesis. Check the default TTS engine and installed voice.")
                            }
                        } catch (e: Exception) {
                            fail(e.message ?: "Could not initialize Android text-to-speech.")
                        }
                    }
                }
            } catch (e: Exception) {
                fail(e.message ?: "Could not start the Android text-to-speech engine.")
            }
        }
    }

    @OptIn(UnstableApi::class)
    private fun exportVideo(audio: File, output: File, images: List<File>, seconds: List<Int>, targetDurationMs: Long, callback: (File?, String) -> Unit) {
        try {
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
                            } else callback(output, "Verified MP4 under 40 seconds with narration audio, scene captions and five original illustrated scenes.")
                        } catch (e: Exception) { output.delete(); callback(null, e.message ?: "Could not verify exported video.") }
                    }
                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                        output.delete(); callback(null, "Video rendering failed: " + (exportException.message ?: "device encoder error"))
                    }
                }).build()
            transformer.start(composition, output.absolutePath)
        } catch (e: Exception) { output.delete(); callback(null, e.message ?: "Video rendering could not start.") }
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
        paint.textSize = 30f
        canvas.drawText("SCENE ${index + 1} / 5", 82f, 205f, paint)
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
        val words = text.replace("\\n", " ").split(Regex("\\s+"))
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
}
