package com.myearning.ai

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.io.IOException
import java.util.concurrent.TimeUnit

object AgentSyncScheduler {
    private const val UNIQUE_NAME = "myearning-agent-result-sync"
    fun ensureScheduled(context: Context) {
        val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val request = PeriodicWorkRequestBuilder<AgentSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(UNIQUE_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }
}

class AgentSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext
        val paused = accountPrefs(app).getBoolean("paused", true)
        val store = AgentConnectionStore(app)
        if (!store.isConfigured()) return Result.success()
        return try {
            val api = AgentApiClient(store)
            if (paused) return Result.success()
            val jobs = listOf("shorts", "book", "product").flatMap { api.listJobSummaries(it) }
                .filter { it.status == "ready_for_review" }
            val prefs = app.getSharedPreferences("agent_sync_" + store.userId(), Context.MODE_PRIVATE)
            val seen = prefs.getStringSet("seen_job_ids", emptySet())?.toMutableSet() ?: mutableSetOf()
            val fresh = if (seen.isEmpty()) jobs.filter { it.reviewDecision.isBlank() }.take(1) else jobs.filter { it.id !in seen && it.reviewDecision.isBlank() }
            jobs.forEach { seen.add(it.id) }
            prefs.edit().putStringSet("seen_job_ids", seen.toList().takeLast(150).toSet()).apply()
            if (fresh.isNotEmpty()) notifyReady(fresh.size, fresh.first().title)
            Result.success()
        } catch (_: IOException) {
            Result.retry()
        } catch (error: IllegalStateException) {
            // A revoked or expired session is not a transient network failure.
            // Clear the stale encrypted session and stop retrying until the user signs in again.
            if (error.message == "UNAUTHORIZED") {
                store.clear()
                Result.success()
            } else {
                Result.retry()
            }
        } catch (_: Exception) {
            Result.retry()
        }
    }

    private fun notifyReady(count: Int, title: String) {
        val context = applicationContext
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel("agent_results", "Agent results", NotificationManager.IMPORTANCE_DEFAULT))
        }
        val intent = PendingIntent.getActivity(
            context, 101, Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, "agent_results")
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle(if (count == 1) "MyEarning AI draft is ready" else "$count MyEarning AI drafts are ready")
            .setContentText(title.ifBlank { "Open the app to review the generated content." })
            .setContentIntent(intent)
            .setAutoCancel(true)
            .build()
        try { NotificationManagerCompat.from(context).notify(4102, notification) } catch (_: SecurityException) { }
    }
}
