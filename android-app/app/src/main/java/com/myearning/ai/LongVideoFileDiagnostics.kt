package com.myearning.ai

import android.media.MediaMetadataRetriever
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.dp
import java.io.File

internal data class LongVideoFileSnapshot(
    val sizeBytes: Long,
    val durationMs: Long,
    val width: Int,
    val height: Int,
    val hasAudio: Boolean,
    val hasVideo: Boolean,
    val fileExists: Boolean
)

internal fun formatVideoFileSize(bytes: Long): String =
    if (bytes <= 0L) "0 MB" else String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))

internal fun inspectLongVideoFile(file: File): LongVideoFileSnapshot {
    val exists = file.isFile && file.length() > 0L
    if (!exists) return LongVideoFileSnapshot(file.length().coerceAtLeast(0L), 0L, 0, 0, false, false, false)
    val retriever = MediaMetadataRetriever()
    return try {
        retriever.setDataSource(file.absolutePath)
        LongVideoFileSnapshot(
            sizeBytes = file.length(),
            durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L,
            width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0,
            height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0,
            hasAudio = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes",
            hasVideo = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes",
            fileExists = true
        )
    } catch (_: Exception) {
        LongVideoFileSnapshot(file.length(), 0L, 0, 0, false, false, true)
    } finally {
        try { retriever.release() } catch (_: Exception) { }
    }
}

@Composable
internal fun LongVideoFileDetails(file: File) {
    val snapshot = remember(file.absolutePath, file.lastModified(), file.length()) {
        inspectLongVideoFile(file)
    }
    val duration = if (snapshot.durationMs > 0L) {
        val seconds = snapshot.durationMs / 1000L
        String.format(java.util.Locale.US, "%d:%02d", seconds / 60L, seconds % 60L)
    } else "Unavailable"
    val resolution = if (snapshot.width > 0 && snapshot.height > 0) "${snapshot.width} × ${snapshot.height}" else "Unavailable"
    val limit = 95L * 1024L * 1024L
    val readiness = when {
        !snapshot.fileExists -> "File missing or empty — regenerate the video preview."
        snapshot.sizeBytes > limit -> "File exceeds the current 95 MiB upload limit."
        !snapshot.hasVideo || !snapshot.hasAudio -> "Audio/video stream could not be verified."
        else -> "File is ready for the current upload-size check."
    }
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text("Video file details", style = MaterialTheme.typography.labelLarge)
        Text("Duration: $duration  •  Size: ${formatVideoFileSize(snapshot.sizeBytes)}  •  Resolution: $resolution",
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text("Upload check: $readiness", style = MaterialTheme.typography.bodySmall,
            color = if (readiness.startsWith("File is ready")) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error)
    }
}
