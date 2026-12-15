package com.myearning.ai

import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Adds a quiet, wholly original ambient instrumental bed to PCM narration.
 * No downloaded music, external API, paid service or third-party recording is used.
 */
internal object OriginalMusicBed {
    data class Result(val mixed: Boolean, val message: String)
    private val cycleCache = ConcurrentHashMap<Int, IntArray>()

    fun mixInPlace(
        wav: File,
        startOffsetMs: Long = 0L,
        fadeInEnabled: Boolean = true,
        fadeOutEnabled: Boolean = true
    ): Result {
        val temp = File(wav.parentFile, wav.nameWithoutExtension + "_music_mix.wav")
        return try {
            val format = inspect(wav)
            require(format.channels in 1..2 && format.bitsPerSample == 16 && format.audioFormat == 1) {
                "Narration WAV is not supported 16-bit PCM; music mix was not applied."
            }
            require(format.dataLength > 0L && format.dataLength % format.blockAlign == 0L) {
                "Narration WAV data is incomplete; music mix was not applied."
            }
            val cycle = cycleCache.getOrPut(format.sampleRate) { makeMusicCycle(format.sampleRate) }
            RandomAccessFile(wav, "r").use { input ->
                RandomAccessFile(temp, "rw").use { output ->
                    output.setLength(0L)
                    writeHeader(output, format.channels, format.sampleRate, format.dataLength)
                    input.seek(format.dataOffset)
                    val frameCount = format.dataLength / format.blockAlign
                    val bufferFrames = 4096
                    val inputBuffer = ByteArray(bufferFrames * format.blockAlign)
                    val outputBuffer = ByteArray(inputBuffer.size)
                    var frame = 0L
                    while (frame < frameCount) {
                        val count = min(bufferFrames.toLong(), frameCount - frame).toInt()
                        val bytes = count * format.blockAlign
                        input.readFully(inputBuffer, 0, bytes)
                        var offset = 0
                        for (i in 0 until count) {
                            var voiceMagnitude = 0
                            for (channel in 0 until format.channels) {
                                val p = offset + channel * 2
                                val sample = (inputBuffer[p].toInt() and 0xff) or (inputBuffer[p + 1].toInt() shl 8)
                                voiceMagnitude += abs(sample.toShort().toInt())
                            }
                            voiceMagnitude /= format.channels
                            val elapsedSeconds = (frame + i).toDouble() / format.sampleRate
                            val remainingSeconds = (frameCount - frame - i).toDouble() / format.sampleRate
                            val fadeIn = if (fadeInEnabled) min(1.0, elapsedSeconds / 2.0) else 1.0
                            val fadeOut = if (fadeOutEnabled) min(1.0, remainingSeconds / 2.0) else 1.0
                            val duck = if (voiceMagnitude > 1050) 0.42 else 1.0
                            val absoluteFrame = startOffsetMs * format.sampleRate / 1000L + frame + i
                            val bed = cycle[(absoluteFrame % cycle.size).toInt()] * fadeIn * fadeOut * duck
                            for (channel in 0 until format.channels) {
                                val p = offset + channel * 2
                                val voice = ((inputBuffer[p].toInt() and 0xff) or (inputBuffer[p + 1].toInt() shl 8)).toShort().toInt()
                                val mixed = (voice + bed).toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
                                outputBuffer[p] = mixed.toByte()
                                outputBuffer[p + 1] = (mixed shr 8).toByte()
                            }
                            offset += format.blockAlign
                        }
                        output.write(outputBuffer, 0, bytes)
                        frame += count
                    }
                    output.fd.sync()
                }
            }
            Files.move(temp.toPath(), wav.toPath(), StandardCopyOption.REPLACE_EXISTING)
            Result(true, "Original ambient music mixed under narration.")
        } catch (e: Exception) {
            temp.delete()
            throw e
        }
    }

    private data class WavFormat(
        val audioFormat: Int, val channels: Int, val sampleRate: Int,
        val blockAlign: Int, val bitsPerSample: Int, val dataOffset: Long, val dataLength: Long
    )

    private fun inspect(file: File): WavFormat {
        RandomAccessFile(file, "r").use { input ->
            require(file.length() >= 44L && readTag(input) == "RIFF")
            readLeInt(input)
            require(readTag(input) == "WAVE")
            var audioFormat = 0
            var channels = 0
            var sampleRate = 0
            var blockAlign = 0
            var bits = 0
            var dataOffset = -1L
            var dataLength = 0L
            while (input.filePointer + 8L <= input.length()) {
                val tag = readTag(input)
                val size = readLeUInt(input)
                val start = input.filePointer
                val end = start + size
                require(end <= input.length()) { "Narration WAV contains a truncated chunk." }
                when (tag) {
                    "fmt " -> {
                        require(size >= 16L)
                        audioFormat = readLeUShort(input)
                        channels = readLeUShort(input)
                        sampleRate = readLeInt(input)
                        readLeInt(input)
                        blockAlign = readLeUShort(input)
                        bits = readLeUShort(input)
                    }
                    "data" -> { dataOffset = start; dataLength = size }
                }
                input.seek(end + (size and 1L))
                if (dataOffset >= 0L && audioFormat != 0) break
            }
            require(dataOffset >= 0L && channels > 0 && sampleRate > 0) { "Narration WAV is missing PCM format or audio data." }
            return WavFormat(audioFormat, channels, sampleRate, blockAlign, bits, dataOffset, dataLength)
        }
    }

    private fun makeMusicCycle(sampleRate: Int): IntArray {
        val frames = sampleRate * 32
        val notes = arrayOf(
            doubleArrayOf(130.81, 164.81, 196.00),
            doubleArrayOf(110.00, 146.83, 174.61),
            doubleArrayOf(123.47, 155.56, 185.00),
            doubleArrayOf(98.00, 130.81, 164.81),
            doubleArrayOf(146.83, 174.61, 220.00),
            doubleArrayOf(116.54, 146.83, 174.61),
            doubleArrayOf(138.59, 164.81, 207.65),
            doubleArrayOf(103.83, 130.81, 155.56)
        )
        return IntArray(frames) { index ->
            val t = index.toDouble() / sampleRate
            val chord = notes[(index / (sampleRate * 4)) % notes.size]
            var value = 0.0
            for ((n, frequency) in chord.withIndex()) {
                val phase = 2.0 * PI * frequency * t
                value += sin(phase) * (if (n == 0) 0.48 else 0.28)
                value += sin(phase * 2.0) * 0.07
            }
            (value * 650.0).toInt().coerceIn(-1500, 1500)
        }
    }

    private fun writeHeader(file: RandomAccessFile, channels: Int, sampleRate: Int, dataLength: Long) {
        require(dataLength <= 0xfffffff0L)
        file.writeBytes("RIFF"); writeLeInt(file, (36L + dataLength).toInt())
        file.writeBytes("WAVE"); file.writeBytes("fmt "); writeLeInt(file, 16)
        writeLeShort(file, 1); writeLeShort(file, channels)
        writeLeInt(file, sampleRate); writeLeInt(file, sampleRate * channels * 2)
        writeLeShort(file, channels * 2); writeLeShort(file, 16)
        file.writeBytes("data"); writeLeInt(file, dataLength.toInt())
    }

    private fun readTag(file: RandomAccessFile): String = CharArray(4) { file.readByte().toInt().toChar() }.concatToString()
    private fun readLeUShort(file: RandomAccessFile): Int = file.readUnsignedByte() or (file.readUnsignedByte() shl 8)
    private fun readLeInt(file: RandomAccessFile): Int = readLeUShort(file) or (readLeUShort(file) shl 16)
    private fun readLeUInt(file: RandomAccessFile): Long = readLeInt(file).toLong() and 0xffffffffL
    private fun writeLeShort(file: RandomAccessFile, value: Int) { file.write(value and 0xff); file.write((value ushr 8) and 0xff) }
    private fun writeLeInt(file: RandomAccessFile, value: Int) {
        file.write(value and 0xff); file.write((value ushr 8) and 0xff)
        file.write((value ushr 16) and 0xff); file.write((value ushr 24) and 0xff)
    }
}
