package com.myearning.ai

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RadialGradient
import android.graphics.Shader
import kotlin.math.min

/** Original, locally drawn vector illustrations. No downloaded or third-party visual assets. */
internal object SceneArtwork {
    fun draw(canvas: Canvas, width: Int, height: Int, brief: String, sceneIndex: Int) {
        val lower = brief.lowercase()
        val cx = width * 0.79f
        val cy = height * 0.47f
        val radius = min(width, height) * 0.19f
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val glowColors = intArrayOf(0x665EC8FF, 0x225EC8FF, 0x005EC8FF)
        paint.shader = RadialGradient(cx, cy, radius * 1.65f, glowColors, null, Shader.TileMode.CLAMP)
        canvas.drawCircle(cx, cy, radius * 1.65f, paint)
        paint.shader = null
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = maxStroke(width)
        paint.color = 0x66FFFFFF
        canvas.drawCircle(cx, cy, radius * 1.22f, paint)
        paint.strokeWidth = maxStroke(width) * 0.55f
        paint.color = 0x44FFD166
        canvas.drawCircle(cx, cy, radius * 1.42f, paint)
        paint.style = Paint.Style.FILL
        paint.color = 0x22FFFFFF
        canvas.drawCircle(cx, cy, radius * 0.95f, paint)

        when {
            listOf("technology", "computer", "digital", "ai", "robot", "software", "cyber").any { lower.contains(it) } -> chip(canvas, cx, cy, radius, paint)
            listOf("money", "finance", "business", "market", "saving", "profit", "econom").any { lower.contains(it) } -> chart(canvas, cx, cy, radius, paint)
            listOf("health", "heart", "medical", "fitness", "body", "doctor").any { lower.contains(it) } -> health(canvas, cx, cy, radius, paint)
            listOf("nature", "forest", "plant", "tree", "climate", "earth", "ocean").any { lower.contains(it) } -> nature(canvas, cx, cy, radius, paint)
            listOf("science", "space", "planet", "atom", "physics", "universe").any { lower.contains(it) } -> atom(canvas, cx, cy, radius, paint)
            listOf("city", "travel", "building", "architecture", "country", "history").any { lower.contains(it) } -> skyline(canvas, cx, cy, radius, paint)
            else -> idea(canvas, cx, cy, radius, paint, sceneIndex)
        }
        paint.shader = null
        paint.style = Paint.Style.FILL
    }

    private fun chip(c: Canvas, x: Float, y: Float, r: Float, p: Paint) {
        p.color = 0xDDFFFFFF.toInt(); p.style = Paint.Style.STROKE; p.strokeWidth = r * 0.055f
        c.drawRoundRect(RectF(x-r*.48f,y-r*.48f,x+r*.48f,y+r*.48f),r*.12f,r*.12f,p)
        for (i in -2..2) {
            val d=i*r*.18f
            c.drawLine(x-r*.62f,y+d,x-r*.48f,y+d,p); c.drawLine(x+r*.48f,y+d,x+r*.62f,y+d,p)
            c.drawLine(x+d,y-r*.62f,x+d,y-r*.48f,p); c.drawLine(x+d,y+r*.48f,x+d,y+r*.62f,p)
        }
        p.style=Paint.Style.FILL; p.color=0xFFFFD166.toInt()
        c.drawRoundRect(RectF(x-r*.22f,y-r*.22f,x+r*.22f,y+r*.22f),r*.05f,r*.05f,p)
    }

    private fun chart(c: Canvas, x: Float, y: Float, r: Float, p: Paint) {
        p.color=0xCCFFFFFF.toInt()
        c.drawRoundRect(RectF(x-r*.58f,y-r*.52f,x-r*.34f,y+r*.48f),r*.05f,r*.05f,p)
        c.drawRoundRect(RectF(x-r*.16f,y-r*.12f,x+r*.08f,y+r*.48f),r*.05f,r*.05f,p)
        c.drawRoundRect(RectF(x+r*.26f,y-r*.42f,x+r*.50f,y+r*.48f),r*.05f,r*.05f,p)
        p.color=0xFFFFD166.toInt(); p.style=Paint.Style.STROKE; p.strokeWidth=r*.075f; p.strokeCap=Paint.Cap.ROUND
        val path=Path().apply { moveTo(x-r*.58f,y-r*.02f); lineTo(x-r*.18f,y-r*.30f); lineTo(x+r*.12f,y-r*.12f); lineTo(x+r*.52f,y-r*.62f) }
        c.drawPath(path,p); p.style=Paint.Style.FILL
        c.drawCircle(x+r*.52f,y-r*.62f,r*.09f,p)
    }

    private fun health(c: Canvas, x: Float, y: Float, r: Float, p: Paint) {
        p.color=0xFFFF7188.toInt()
        val heart=Path().apply {
            moveTo(x,y+r*.52f); cubicTo(x-r*.82f,y-r*.02f,x-r*.62f,y-r*.62f,x,y-r*.20f)
            cubicTo(x+r*.62f,y-r*.62f,x+r*.82f,y-r*.02f,x,y+r*.52f); close()
        }
        c.drawPath(heart,p)
        p.color=0xFFFFFFFF.toInt(); p.style=Paint.Style.STROKE; p.strokeWidth=r*.065f; p.strokeCap=Paint.Cap.ROUND
        val pulse=Path().apply { moveTo(x-r*.48f,y); lineTo(x-r*.20f,y); lineTo(x-r*.07f,y-r*.23f); lineTo(x+r*.08f,y+r*.18f); lineTo(x+r*.23f,y); lineTo(x+r*.48f,y) }
        c.drawPath(pulse,p); p.style=Paint.Style.FILL
    }

    private fun nature(c: Canvas, x: Float, y: Float, r: Float, p: Paint) {
        p.color=0xFF78D6A2.toInt(); p.style=Paint.Style.STROKE; p.strokeWidth=r*.055f; p.strokeCap=Paint.Cap.ROUND
        c.drawLine(x,y+r*.55f,x,y-r*.42f,p)
        val left=Path().apply { moveTo(x,y+r*.16f); cubicTo(x-r*.75f,y-r*.02f,x-r*.66f,y-r*.62f,x-r*.06f,y-r*.47f); cubicTo(x+r*.02f,y-r*.24f,x+r*.03f,y-r*.02f,x,y+r*.16f) }
        val right=Path().apply { moveTo(x,y-r*.04f); cubicTo(x+r*.75f,y-r*.20f,x+r*.66f,y-r*.80f,x+r*.06f,y-r*.65f); cubicTo(x-r*.02f,y-r*.42f,x-r*.03f,y-r*.20f,x,y-r*.04f) }
        c.drawPath(left,p); c.drawPath(right,p); p.style=Paint.Style.FILL
    }

    private fun atom(c: Canvas, x: Float, y: Float, r: Float, p: Paint) {
        p.color=0xCCFFFFFF.toInt(); p.style=Paint.Style.STROKE; p.strokeWidth=r*.045f
        c.drawOval(RectF(x-r*.66f,y-r*.24f,x+r*.66f,y+r*.24f),p)
        c.save(); c.rotate(60f,x,y); c.drawOval(RectF(x-r*.66f,y-r*.24f,x+r*.66f,y+r*.24f),p)
        c.rotate(60f,x,y); c.drawOval(RectF(x-r*.66f,y-r*.24f,x+r*.66f,y+r*.24f),p); c.restore()
        p.style=Paint.Style.FILL; p.color=0xFFFFD166.toInt(); c.drawCircle(x,y,r*.13f,p)
    }

    private fun skyline(c: Canvas, x: Float, y: Float, r: Float, p: Paint) {
        val colors=intArrayOf(0xCCFFFFFF.toInt(),0x99FFFFFF.toInt(),0xDDFFD166.toInt())
        val widths=floatArrayOf(.28f,.24f,.30f)
        val heights=floatArrayOf(.72f,.52f,.90f)
        for(i in 0..2){
            val bx=x+(i-1)*r*.36f
            val bw=r*widths[i]
            val top=y+r*.42f-r*heights[i]
            p.color=colors[i]; c.drawRoundRect(RectF(bx-bw/2,top,bx+bw/2,y+r*.42f),r*.035f,r*.035f,p)
            p.color=0xFF334A6B.toInt()
            for(row in 0..2) for(col in 0..1) c.drawRect(bx-bw*.28f+col*bw*.36f,top+r*.10f+row*r*.15f,bx-bw*.15f+col*bw*.36f,top+r*.19f+row*r*.15f,p)
        }
    }

    private fun idea(c: Canvas, x: Float, y: Float, r: Float, p: Paint, index: Int) {
        p.color=0xFFFFD166.toInt()
        c.drawRoundRect(RectF(x-r*.28f,y-r*.48f,x+r*.28f,y+r*.12f),r*.24f,r*.24f,p)
        p.color=0xCCFFFFFF.toInt()
        c.drawRoundRect(RectF(x-r*.18f,y+r*.12f,x+r*.18f,y+r*.24f),r*.04f,r*.04f,p)
        c.drawRoundRect(RectF(x-r*.15f,y+r*.27f,x+r*.15f,y+r*.36f),r*.04f,r*.04f,p)
        p.style=Paint.Style.STROKE; p.strokeWidth=r*.045f
        for(i in 0..7){ val angle=i*45f; c.save(); c.rotate(angle,x,y-r*.18f); c.drawLine(x,y-r*.62f,x,y-r*.78f,p); c.restore() }
        p.style=Paint.Style.FILL
    }

    private fun maxStroke(width: Int) = (width * 0.0032f).coerceAtLeast(2f)
}
