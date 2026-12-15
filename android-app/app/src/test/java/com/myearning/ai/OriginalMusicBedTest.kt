package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.RandomAccessFile

class OriginalMusicBedTest {
    @Test fun mixesOriginalMusicIntoPcmNarrationWithoutChangingDuration() {
        val file = File.createTempFile("myearning-music-test", ".wav")
        try {
            writeSilentPcmWav(file, sampleRate = 8000, seconds = 3)
            val originalLength = file.length()
            val result = OriginalMusicBed.mixInPlace(file)
            assertTrue(result.mixed)
            assertTrue(result.message.contains("Original ambient music"))
            assertEquals(originalLength, file.length())
            RandomAccessFile(file, "r").use { wav ->
                val header = ByteArray(44)
                wav.readFully(header)
                assertEquals("RIFF", String(header, 0, 4, Charsets.US_ASCII))
                assertEquals("WAVE", String(header, 8, 4, Charsets.US_ASCII))
                assertEquals("data", String(header, 36, 4, Charsets.US_ASCII))
                val audio = ByteArray(8192)
                wav.readFully(audio)
                assertTrue("Music bed should create non-silent samples", audio.any { it.toInt() != 0 })
            }
        } finally {
            file.delete()
        }
    }

    @Test fun rejectsNonWavInput() {
        val file = File.createTempFile("myearning-invalid-audio", ".wav")
        try {
            file.writeText("not a wave file")
            var rejected = false
            try { OriginalMusicBed.mixInPlace(file) } catch (_: IllegalArgumentException) { rejected = true } catch (_: Exception) { rejected = true }
            assertTrue(rejected)
        } finally {
            file.delete()
        }
    }

    private fun writeSilentPcmWav(file: File, sampleRate: Int, seconds: Int) {
        val dataLength = sampleRate * seconds * 2
        RandomAccessFile(file, "rw").use { wav ->
            wav.setLength(0)
            wav.writeBytes("RIFF"); leInt(wav, 36 + dataLength)
            wav.writeBytes("WAVE"); wav.writeBytes("fmt "); leInt(wav, 16)
            leShort(wav, 1); leShort(wav, 1); leInt(wav, sampleRate)
            leInt(wav, sampleRate * 2); leShort(wav, 2); leShort(wav, 16)
            wav.writeBytes("data"); leInt(wav, dataLength)
            val zeroes = ByteArray(8192)
            var remaining = dataLength
            while (remaining > 0) {
                val count = minOf(remaining, zeroes.size)
                wav.write(zeroes, 0, count)
                remaining -= count
            }
        }
    }

    private fun leShort(file: RandomAccessFile, value: Int) {
        file.write(value and 0xff); file.write((value ushr 8) and 0xff)
    }
    private fun leInt(file: RandomAccessFile, value: Int) {
        file.write(value and 0xff); file.write((value ushr 8) and 0xff)
        file.write((value ushr 16) and 0xff); file.write((value ushr 24) and 0xff)
    }
}
