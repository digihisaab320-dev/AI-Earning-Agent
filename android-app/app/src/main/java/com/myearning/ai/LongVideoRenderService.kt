package com.myearning.ai

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File

/**
 * Keeps long-form TTS + Media3 export alive when the Activity is backgrounded.
 * Android may still stop work after force-stop, reboot, or severe resource pressure.
 */
class LongVideoRenderService : Service() {
    private var activeJobId: String? = null
    private var renderWakeLock: android.os.PowerManager.WakeLock? = null

    override fun onCreate() {
        super.onCreate()
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Long video rendering", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val artifactJson = intent?.getStringExtra(EXTRA_ARTIFACT)
        val jobId = intent?.getStringExtra(EXTRA_JOB_ID)?.take(100)
        if (artifactJson.isNullOrBlank() || jobId.isNullOrBlank()) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        if (activeJobId == jobId) return START_NOT_STICKY
        val accepted = synchronized(renderLock) {
            if (activeRenderJobId == null) {
                activeRenderJobId = jobId
                true
            } else false
        }
        if (!accepted) {
            sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName)
                .putExtra(EXTRA_JOB_ID, jobId)
                .putExtra(EXTRA_STATUS, "busy")
                .putExtra(EXTRA_MESSAGE, "Another long-video preview is already rendering. Please retry after it finishes.")
                .putExtra(EXTRA_FILE_PATH, ""))
            if (activeJobId == null) stopSelf(startId)
            return START_NOT_STICKY
        }
        activeJobId = jobId
        try {
            val notification = notification("Preparing narration and rendering your long video…")
            if (Build.VERSION.SDK_INT >= 35) {
                // Android 15 introduced the dedicated media-processing foreground-service type.
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                // Android 14 requires an explicit type; use the declared special-use subtype.
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            val power = getSystemService(android.os.PowerManager::class.java)
            renderWakeLock = power.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "$packageName:LongVideoRender").apply { setReferenceCounted(false); acquire() }
            val artifact = JSONObject(artifactJson)
            Thread({
                LongVideoRenderer(
                    applicationContext,
                    AgentApiClient(AgentConnectionStore(applicationContext))
                ).render(artifact) { file, message ->
                val status = if (file != null) "complete" else "failed"
                val renderedOutput = artifact.optJSONObject("output")
                val description = renderedOutput?.optString("description").orEmpty()
                val mediaAssets = renderedOutput?.optJSONArray("mediaAssets")
                val result = JSONObject().put("status", status)
                    .put("message", message)
                    .put("filePath", file?.absolutePath ?: "")
                    .put("description", description)
                    .put("mediaAssets", mediaAssets)
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString(RESULT_PREFIX + jobId, result.toString()).apply()
                sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName)
                    .putExtra(EXTRA_JOB_ID, jobId)
                    .putExtra(EXTRA_STATUS, status)
                    .putExtra(EXTRA_MESSAGE, message)
                    .putExtra(EXTRA_FILE_PATH, file?.absolutePath ?: "")
                    .putExtra(EXTRA_DESCRIPTION, description)
                    .putExtra(EXTRA_MEDIA_ASSETS, mediaAssets?.toString().orEmpty()))
                activeJobId = null
                synchronized(renderLock) { if (activeRenderJobId == jobId) activeRenderJobId = null }
                releaseRenderWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                }
            }, "MyEarningLongVideoRender").start()
        } catch (error: Exception) {
            val message = error.message ?: "Long-video rendering could not start."
            val result = JSONObject().put("status", "failed").put("message", message).put("filePath", "")
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(RESULT_PREFIX + jobId, result.toString()).apply()
            sendBroadcast(Intent(ACTION_RESULT).setPackage(packageName)
                .putExtra(EXTRA_JOB_ID, jobId).putExtra(EXTRA_STATUS, "failed")
                .putExtra(EXTRA_MESSAGE, message).putExtra(EXTRA_FILE_PATH, ""))
            activeJobId = null
            synchronized(renderLock) { if (activeRenderJobId == jobId) activeRenderJobId = null }
            releaseRenderWakeLock()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun notification(message: String): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("MyEarning AI • Long video")
            .setContentText(message)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    override fun onDestroy() {
        activeJobId?.let { jobId -> synchronized(renderLock) { if (activeRenderJobId == jobId) activeRenderJobId = null } }
        activeJobId = null
        releaseRenderWakeLock()
        super.onDestroy()
    }

    private fun releaseRenderWakeLock() {
        renderWakeLock?.let { if (it.isHeld) it.release() }
        renderWakeLock = null
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_RESULT = "com.myearning.ai.LONG_VIDEO_RENDER_RESULT"
        const val EXTRA_JOB_ID = "job_id"
        const val EXTRA_STATUS = "status"
        const val EXTRA_MESSAGE = "message"
        const val EXTRA_FILE_PATH = "file_path"
        const val EXTRA_DESCRIPTION = "description"
        const val EXTRA_MEDIA_ASSETS = "media_assets"
        private const val EXTRA_ARTIFACT = "artifact_json"
        private const val CHANNEL_ID = "long_video_render"
        private const val NOTIFICATION_ID = 4207
        const val PREFS = "long_video_render_state"
        const val RESULT_PREFIX = "result_"
        private val renderLock = Any()
        @Volatile private var activeRenderJobId: String? = null

        fun savedResult(context: android.content.Context, jobId: String): JSONObject? {
            val raw = context.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)
                .getString(RESULT_PREFIX + jobId, null) ?: return null
            return try { JSONObject(raw) } catch (_: Exception) { null }
        }

        fun deleteSavedResult(context: android.content.Context, jobId: String) {
            val prefs = context.getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE)
            val saved = savedResult(context, jobId)
            saved?.optString("filePath")?.takeIf { it.isNotBlank() }?.let { path ->
                runCatching { File(path).delete() }
            }
            prefs.edit().remove(RESULT_PREFIX + jobId).apply()
        }

        fun start(context: android.content.Context, jobId: String, artifact: JSONObject) {
            val intent = Intent(context, LongVideoRenderService::class.java)
                .putExtra(EXTRA_JOB_ID, jobId)
                .putExtra(EXTRA_ARTIFACT, artifact.toString())
            ContextCompat.startForegroundService(context, intent)
        }
    }
}
