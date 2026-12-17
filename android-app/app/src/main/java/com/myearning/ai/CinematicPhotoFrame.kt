package com.myearning.ai

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Shader
import android.graphics.Typeface
import kotlin.math.max

/** Full-frame photographic scene treatment: no generic icon or text-card fallback. */
internal object CinematicPhotoFrame {
    fun render(source: Bitmap, title: String, caption: String, width: Int, height: Int, sceneIndex: Int): Bitmap {
        require(source.width >= 640 && source.height >= 360) { "Scene photo resolution is too small." }
        val output = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        val scale = max(width.toFloat() / source.width, height.toFloat() / source.height)
        val cropWidth = (width / scale).toInt().coerceIn(1, source.width)
        val cropHeight = (height / scale).toInt().coerceIn(1, source.height)
        val left = ((source.width - cropWidth) / 2).coerceAtLeast(0)
        val top = ((source.height - cropHeight) / 2).coerceAtLeast(0)
        val sourceRect = Rect(left, top, left + cropWidth, top + cropHeight)
        val destinationRect = Rect(0, 0, width, height)
        canvas.drawBitmap(source, sourceRect, destinationRect, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))

        val wash = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x18000000 }
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), wash)
        val gradient = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(
                0f, height * 0.48f, 0f, height.toFloat(),
                intArrayOf(Color.TRANSPARENT, 0xD9000000.toInt()),
                null, Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, height * 0.42f, width.toFloat(), height.toFloat(), gradient)

        val horizontal = width * 0.075f
        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xF2FFFFFF.toInt()
            textSize = width * 0.028f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            setShadowLayer(width * 0.004f, 0f, 2f, Color.BLACK)
        }
        canvas.drawText(title.take(64).uppercase(), horizontal, height * 0.09f, titlePaint)

        val markerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xD6FFFFFF.toInt()
            textSize = width * 0.022f
            typeface = Typeface.create("sans-serif", Typeface.NORMAL)
        }
        canvas.drawText("SCENE " + (sceneIndex + 1).toString().padStart(2, '0'), horizontal, height * 0.125f, markerPaint)

        val captionPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = width * if (height > width) 0.061f else 0.047f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            textAlign = Paint.Align.CENTER
            setShadowLayer(width * 0.006f, 0f, 3f, Color.BLACK)
        }
        val maxLineWidth = width * 0.84f
        val lines = wrap(caption, captionPaint, maxLineWidth, if (height > width) 3 else 2)
        val lineHeight = captionPaint.textSize * 1.18f
        val startY = height * 0.82f - (lines.size - 1) * lineHeight / 2f
        lines.forEachIndexed { index, line ->
            canvas.drawText(line, width / 2f, startY + index * lineHeight, captionPaint)
        }
        return output
    }

    private fun wrap(text: String, paint: Paint, maxWidth: Float, maxLines: Int): List<String> {
        val words = text.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
        val lines = ArrayList<String>()
        var current = ""
        for (word in words) {
            val candidate = if (current.isEmpty()) word else "$current $word"
            if (paint.measureText(candidate) <= maxWidth || current.isEmpty()) current = candidate
            else {
                lines += current
                current = word
                if (lines.size == maxLines - 1) break
            }
        }
        if (current.isNotBlank() && lines.size < maxLines) lines += current
        if (lines.size == maxLines && words.joinToString(" ").length > lines.joinToString(" ").length) {
            val last = lines.last()
            lines[lines.lastIndex] = last.take(maxOf(1, last.length - 1)).trimEnd() + "…"
        }
        return lines
    }
}
