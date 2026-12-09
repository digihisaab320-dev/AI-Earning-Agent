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
            // Read-only XAUUSD signal checks remain independent of content-generation pause.
            // The backend must explicitly certify fresh broker data, news clearance and risk checks.
            val market = api.tradingMarket()
            maybeNotifyXauSetup(market)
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

    private fun maybeNotifyXauSetup(market: org.json.JSONObject) {
        val signal = market.optString("signal").uppercase()
        val score = market.optInt("setupScore", 0)
        val setupId = market.optString("setupId")
        val quoteAsOf = market.optString("quoteAsOf")
        val quoteTime = try { java.time.Instant.parse(quoteAsOf).toEpochMilli() } catch (_: Exception) { 0L }
        val ageMs = System.currentTimeMillis() - quoteTime
        val validUntil = try { java.time.Instant.parse(market.optString("validUntil")).toEpochMilli() } catch (_: Exception) { 0L }
        val safeToNotify = signal in setOf("BUY", "SELL") &&
            market.optBoolean("tradableDataVerified", false) &&
            market.optBoolean("brokerQuoteVerified", false) &&
            market.optBoolean("newsFilterPassed", false) &&
            market.optString("dataQuality") == "broker_verified" &&
            score >= 80 && setupId.isNotBlank() &&
            quoteTime > 0L && ageMs in -30_000..60_000 &&
            validUntil > System.currentTimeMillis()
        if (!safeToNotify) return

        val context = applicationContext
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val prefs = context.getSharedPreferences("agent_sync_" + AgentConnectionStore(context).userId(), Context.MODE_PRIVATE)
        if (prefs.getString("last_xau_setup_id", null) == setupId) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel("xau_signals", "XAUUSD trading setups", NotificationManager.IMPORTANCE_HIGH))
        }
        val intent = Intent(context, MainActivity::class.java)
            .putExtra("open_trading", true)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending = PendingIntent.getActivity(
            context, 4103, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, "xau_signals")
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle("XAUUSD $signal setup available")
            .setContentText("Quality score $score/100 • Review entry, stop-loss and targets in Studio.")
            .setStyle(NotificationCompat.BigTextStyle().bigText(
                "A verified XAUUSD $signal setup passed the strategy, VWAP, news and risk filters. Open Studio and review it before deciding."
            ))
            .setContentIntent(pending)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(4103, notification)
            prefs.edit().putString("last_xau_setup_id", setupId).apply()
        } catch (_: SecurityException) { }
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
