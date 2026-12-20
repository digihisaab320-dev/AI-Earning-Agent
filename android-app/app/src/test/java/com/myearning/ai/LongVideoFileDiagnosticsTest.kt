package com.myearning.ai

import org.junit.Assert.assertEquals
import org.junit.Test

class LongVideoFileDiagnosticsTest {
    @Test fun formatsVideoFileSizeInMiB() {
        assertEquals("0 MB", formatVideoFileSize(0L))
        assertEquals("1.0 MB", formatVideoFileSize(1024L * 1024L))
        assertEquals("95.0 MB", formatVideoFileSize(95L * 1024L * 1024L))
    }
}
