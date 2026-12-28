package com.myearning.ai

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.InetAddress
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun missingSceneVisualIndexes(visuals: List<JSONObject?>): List<Int> = visuals.indices.filter { visuals[it] == null }

internal fun sceneVisualFailureSummary(failures: Map<Int, String>, limit: Int = 6): String =
    failures.toSortedMap().entries.take(limit).joinToString(" | ") { (index, reason) ->
        "Scene ${index + 1}: ${reason.replace(Regex("\\s+"), " ").take(220)}"
    }

internal fun sceneVisualRetryDelaySeconds(message: String): Int? {
    val normalized = message.uppercase()
    if (!normalized.contains("PIXABAY_RATE_LIMITED") &&
        !normalized.contains("OPENVERSE_RATE_LIMITED") &&
        !normalized.contains("PIXABAY_SEARCH_FAILED_429") &&
        !normalized.contains("OPENVERSE_SEARCH_FAILED_429") &&
        !Regex("HTTP\\s*429").containsMatchIn(normalized)) return null
    val seconds = Regex("Retry after (\\d+) seconds", RegexOption.IGNORE_CASE)
        .find(message)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 60
    return seconds.coerceIn(1, 120)
}

data class AgentJob(
    val id: String,
    val studio: String,
    val status: String,
    val title: String,
    val summary: String,
    val artifact: JSONObject?,
    val reviewDecision: String,
    val errorCode: String
)

class AgentConnectionStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("agent_connection", Context.MODE_PRIVATE)
    private val alias = "myearning_agent_access_v1"

    fun endpoint(): String = BuildConfig.AGENT_WORKER_URL
    fun isConfigured(): Boolean = endpoint().startsWith("https://") && prefs.contains("token_enc")

    // A device remains trusted until app data is removed/reinstalled or another account is signed in.
    fun isDeviceTrusted(): Boolean =
        isConfigured() && prefs.getString("trusted_user_id", null) == userId()

    fun markDeviceTrusted() {
        check(isConfigured()) { "Agent connection is not configured." }
        prefs.edit().putString("trusted_user_id", userId()).apply()
    }

    fun setEndpoint(endpointInput: String) {
        val endpoint = endpointInput.trim().trimEnd('/')
        require(endpoint.startsWith("https://")) { "Worker URL must use HTTPS." }
        require(endpoint == BuildConfig.AGENT_WORKER_URL) { "Worker URL does not match this app build environment." }
        prefs.edit().putString("endpoint", endpoint).apply()
    }

    fun save(endpointInput: String, tokenInput: String, userId: String): Boolean {
        val endpoint = endpointInput.trim().trimEnd('/')
        val token = tokenInput.trim()
        val accountId = userId.trim()
        require(endpoint.startsWith("https://")) { "Worker URL must use HTTPS." }
        require(token.length >= 32) { "Session token appears too short." }
        require(accountId.isNotBlank()) { "Account ID is missing." }
        val previousAccountId = prefs.getString("user_id", null)
        var previousTradingSessionRevoked = true
        if (!previousAccountId.isNullOrBlank() && previousAccountId != accountId) {
            prefs.edit().remove("trusted_user_id").apply()
            previousTradingSessionRevoked = clearTradingSession()
            // Do not switch Agent identities while the previous Trading bearer
            // is still active on the server. Keep its encrypted local copy so
            // the owner can retry revocation instead of orphaning the session.
            if (!previousTradingSessionRevoked) return false
        }

        // Claim existing on-device workspace data once for the first account.
        // Later accounts always receive a separate preference namespace.
        if (prefs.getString("user_id", null).isNullOrBlank()) {
            val legacy = contextPrefs()
            val account = context.getSharedPreferences("myearning_account_" + accountId, Context.MODE_PRIVATE)
            if (legacy.all.isNotEmpty()) {
                val editor = account.edit()
                val existingKeys = account.all.keys
                legacy.all.forEach { (key, value) ->
                    if (key !in existingKeys) {
                        when (value) {
                            is String -> editor.putString(key, value)
                            is Boolean -> editor.putBoolean(key, value)
                            is Int -> editor.putInt(key, value)
                            is Long -> editor.putLong(key, value)
                            is Float -> editor.putFloat(key, value)
                            is Set<*> -> editor.putStringSet(key, value.filterIsInstance<String>().toSet())
                        }
                    }
                }
                editor.apply()
                legacy.edit().clear().apply()
            }
        }

        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        val combined = cipher.iv + encrypted
        prefs.edit()
            .putString("endpoint", endpoint)
            .putString("user_id", accountId)
            .putString("token_enc", Base64.encodeToString(combined, Base64.NO_WRAP))
            .apply()
        return previousTradingSessionRevoked
    }

    fun userId(): String = prefs.getString("user_id", "") ?: ""

    private fun contextPrefs(): SharedPreferences =
        context.getSharedPreferences("myearning", Context.MODE_PRIVATE)

    fun clear(): Boolean {
        val tradingRevoked = clearTradingSession()
        // Keep the Agent login available when remote Trading revocation cannot
        // be confirmed, so the owner can retry safely.
        if (!tradingRevoked) return false
        prefs.edit().clear().apply()
        return true
    }

    private fun clearTradingSession(): Boolean {
        val ownerId = userId()
        val tradingRevoked = try {
            if (ownerId.isBlank()) true else revokeTradingSessionForOwner(context, ownerId)
        } catch (_: Exception) {
            false
        }
        // Never discard the only local bearer capable of revoking the remote
        // Trading session. A failed revoke must be retryable.
        if (!tradingRevoked) return false
        context.getSharedPreferences("exness_trading_session_v1", Context.MODE_PRIVATE)
            .edit().clear().apply()
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                .deleteEntry("myearning_exness_trading_session_v1")
        } catch (_: Exception) {
            // Local token removal remains effective if Keystore cleanup is unavailable.
        }
        return true
    }

    fun token(): String {
        val encoded = prefs.getString("token_enc", null) ?: error("Agent connection is not configured.")
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        val iv = bytes.copyOfRange(0, 12)
        val ciphertext = bytes.copyOfRange(12, bytes.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }
}

fun accountPrefs(context: Context): SharedPreferences {
    val accountId = AgentConnectionStore(context).userId()
    val name = if (accountId.isBlank()) "myearning" else "myearning_account_" + accountId
    return context.getSharedPreferences(name, Context.MODE_PRIVATE)
}

class AgentApiClient(private val store: AgentConnectionStore) {
    fun authenticate(endpoint: String, email: String, password: String, register: Boolean): JSONObject {
        store.setEndpoint(endpoint)
        val path = if (register) "/v1/auth/register" else "/v1/auth/login"
        val result = request(path, "POST", JSONObject().put("email", email).put("password", password), false)
        if (register && result.optBoolean("verificationRequired")) return result
        val sessionToken = result.getJSONObject("session").getString("token")
        val userId = result.getJSONObject("user").getString("id")
        val previousTradingSessionRevoked = store.save(endpoint, sessionToken, userId)
        check(previousTradingSessionRevoked) {
            "Previous Trading session revoke could not be confirmed. Retry sign-in after checking the connection."
        }
        return result
    }

    fun authenticatePassphrase(endpoint: String, passphrase: String): JSONObject {
        store.setEndpoint(endpoint)
        val result = request("/v1/auth/passphrase/login", "POST", JSONObject().put("passphrase", passphrase), false)
        val sessionToken = result.getJSONObject("session").getString("token")
        val userId = result.getJSONObject("user").getString("id")
        val previousTradingSessionRevoked = store.save(endpoint, sessionToken, userId)
        result.put("previousTradingSessionRevoked", previousTradingSessionRevoked)
        return result
    }

    fun resendVerification(email: String): JSONObject =
        request("/v1/auth/resend-verification", "POST", JSONObject().put("email", email), false)
    fun requestPasswordReset(email: String): JSONObject =
        request("/v1/auth/forgot-password", "POST", JSONObject().put("email", email), false)
    fun providerStatus(): JSONObject = request("/v1/providers", "GET", null, true)
    fun readiness(): JSONObject = request("/v2/readiness", "GET", null, true)
    fun quotaMonitor(): JSONObject = request("/v2/quota-monitor", "GET", null, true)
    fun dashboardSnapshot(): JSONObject = request("/v2/dashboard", "GET", null, true)
    fun researchSnapshot(): JSONObject = request("/v2/research", "GET", null, true)
    fun findSceneVisuals(briefs: List<String>, characterDescription: String? = null): JSONObject {
        require(briefs.size in 5..18 && briefs.all { it.trim().length in 12..500 }) { "SCENE_VISUAL_BRIEFS_INVALID" }
        // FLUX multi-reference inputs must be below 512x512. Create one private identity image.
        val referenceKeys = if (!characterDescription.isNullOrBlank() && characterDescription.trim().length in 30..500) {
            try {
                val reference = generateSceneVisual(
                    "Photorealistic neutral character identity reference portrait, head and shoulders, plain softly lit background. Preserve this exact fictional character identity for later scenes: " +
                        characterDescription.trim() + ". No text, no collage, no watermark.",
                    0, emptyList(), 384, 384
                )
                val key = reference.optString("assetKey")
                if (key.startsWith(store.userId() + "/") && reference.optInt("width") in 256..511 && reference.optInt("height") in 256..511) listOf(key) else emptyList()
            } catch (_: Exception) { emptyList() }
        } else emptyList()
        val generated = arrayOfNulls<JSONObject>(briefs.size)
        val missing = mutableListOf<Int>()
        val sceneFailures = java.util.concurrent.ConcurrentHashMap<Int, String>()
        val pool = java.util.concurrent.Executors.newFixedThreadPool(minOf(2, briefs.size))
        try {
            val tasks = briefs.mapIndexed { index, brief ->
                java.util.concurrent.Callable {
                    index to try {
                        val scenePrompt = if (!characterDescription.isNullOrBlank()) "Recurring protagonist identity: " + characterDescription.trim() + ". If a character reference image is supplied, match it; otherwise follow this identity description. " + brief.trim() else brief.trim()
                        generateSceneVisual(scenePrompt, index, referenceKeys)
                    } catch (error: Exception) {
                        sceneFailures[index] = error.cause?.message ?: error.message ?: error.javaClass.simpleName
                        null
                    }
                }
            }
            val futures = pool.invokeAll(tasks, 13L, java.util.concurrent.TimeUnit.MINUTES)
            futures.forEachIndexed { index, future ->
                val visual = try {
                    if (future.isCancelled) { sceneFailures[index] = "SCENE_GENERATION_TIMEOUT_13_MIN"; null }
                    else future.get().second
                } catch (error: Exception) {
                    sceneFailures[index] = error.cause?.message ?: error.message ?: error.javaClass.simpleName
                    null
                }
                if (visual == null) missing += index else generated[index] = visual
            }
        } finally {
            pool.shutdownNow()
        }

            // Retry free FLUX -> AI Horde for failed scenes before using licensed stock media.
            val remaining = missingSceneVisualIndexes(generated.toList())
            if (remaining.isNotEmpty()) {
                val retryPool = java.util.concurrent.Executors.newFixedThreadPool(minOf(2, remaining.size))
                try {
                    val retryTasks = remaining.map { index ->
                        java.util.concurrent.Callable {
                            index to try {
                                val scenePrompt = if (!characterDescription.isNullOrBlank()) {
                                    "Recurring protagonist identity: " + characterDescription.trim() +
                                        ". If a character reference image is supplied, match it; otherwise follow this identity description. " +
                                        briefs[index].trim()
                                } else briefs[index].trim()
                                generateSceneVisual(scenePrompt, index, referenceKeys)
                            } catch (error: Exception) {
                                sceneFailures[index] = error.cause?.message ?: error.message ?: error.javaClass.simpleName
                                null
                            }
                        }
                    }
                    val retryFutures = retryPool.invokeAll(retryTasks, 13L, java.util.concurrent.TimeUnit.MINUTES)
                    retryFutures.forEachIndexed { retryIndex, future ->
                        val sceneIndex = remaining[retryIndex]
                        val result = try {
                            if (future.isCancelled) { sceneFailures[sceneIndex] = "SCENE_RETRY_TIMEOUT_13_MIN"; null }
                            else future.get().second
                        } catch (error: Exception) {
                            sceneFailures[sceneIndex] = error.cause?.message ?: error.message ?: error.javaClass.simpleName
                            null
                        }
                        if (result != null) { generated[sceneIndex] = result; sceneFailures.remove(sceneIndex) }
                    }
                } finally {
                    retryPool.shutdownNow()
                }
            }

        var stockResponse: JSONObject? = null
        var stockFailure = ""
        val remainingBeforeStock = missingSceneVisualIndexes(generated.toList())
        if (remainingBeforeStock.isNotEmpty()) {
            // Query licensed stock sources only for scenes that both free AI providers failed to supply.
            val scenes = JSONArray()
            remainingBeforeStock.forEach { scenes.put(briefs[it].trim()) }
            stockResponse = try {
                var attempt = 0
                var response: JSONObject? = null
                while (response == null) {
                    try {
                        response = request("/v2/scene-visuals", "POST", JSONObject().put("scenes", scenes), true)
                    } catch (error: Exception) {
                        val retryDelay = sceneVisualRetryDelaySeconds(error.message.orEmpty())
                        if (attempt >= 1 || retryDelay == null) throw error
                        // Provider 429s are temporary. Keep this preview alive and retry once
                        // after the provider's Retry-After window instead of failing on both phones.
                        Thread.sleep(retryDelay * 1000L)
                        attempt++
                    }
                }
                response
            } catch (error: Exception) {
                stockFailure = error.message.orEmpty().take(1200)
                null
            }
            val stockAssets = stockResponse?.optJSONArray("assets") ?: JSONArray()
            for (i in 0 until stockAssets.length()) {
                val asset = stockAssets.optJSONObject(i) ?: continue
                val localSceneIndex = asset.optInt("sceneIndex", -1)
                val sceneIndex = remainingBeforeStock.getOrNull(localSceneIndex) ?: continue
                if (generated[sceneIndex] == null && !asset.optString("imageUrl").isNullOrBlank()) {
                    asset.put("sceneIndex", sceneIndex)
                    generated[sceneIndex] = asset
                }
            }
        }
        val assets = JSONArray()
        val stillMissing = missingSceneVisualIndexes(generated.toList())
        require(stillMissing.isEmpty()) {
            "SCENE_VISUAL_UNAVAILABLE: scenes ${stillMissing.joinToString { (it + 1).toString() }}; free FLUX and AI Horde retry plus licensed stock fallback could not supply every scene." +
                (sceneVisualFailureSummary(sceneFailures.filterKeys { it in stillMissing }).takeIf { it.isNotBlank() }?.let { " Generation diagnostics: $it" } ?: "") +
                if (stockFailure.isNotBlank()) " Stock diagnostics: ${stockFailure.take(650)}" else ""
        }
        generated.forEach { asset -> assets.put(asset!!) }
        return JSONObject()
            .put("ready", true)
            .put("assets", assets)
            .put("requiredScenes", briefs.size)
            .put("missingSceneIndexes", JSONArray())
            .put("providerDiagnostics", stockResponse?.optJSONArray("providerDiagnostics") ?: JSONArray())
    }

    private fun generateSceneVisual(prompt: String, sceneIndex: Int, referenceAssetKeys: List<String> = emptyList(), width: Int = 1024, height: Int = 768): JSONObject {
        val body = JSONObject().put("prompt", prompt).put("sceneIndex", sceneIndex).put("width", width).put("height", height)
        if (referenceAssetKeys.isNotEmpty()) body.put("referenceAssetKeys", JSONArray(referenceAssetKeys))
        if (width < 512 && height < 512) body.put("referenceOnly", true)
        val response = request("/v2/scene-visuals/generate", "POST", body, true)
        var visual = response.optJSONObject("visual")
        if (visual?.optString("status") == "queued") {
            val jobId = visual.optString("jobId")
            require(jobId.isNotBlank()) { "HORDE_IMAGE_JOB_ID_MISSING" }
            val deadline = System.currentTimeMillis() + 12L * 60L * 1000L
            visual = null
            while (System.currentTimeMillis() < deadline) {
                Thread.sleep(5000L)
                val status = request("/v2/scene-visuals/horde/$jobId", "GET", null, true)
                when (status.optString("status")) {
                    "complete" -> {
                        visual = status.optJSONObject("asset")
                        break
                    }
                    "failed" -> error(status.optString("error", "HORDE_IMAGE_GENERATION_FAILED"))
                }
            }
            require(visual != null) { "HORDE_IMAGE_QUEUE_TIMEOUT" }
        }
        require(!visual?.optString("imageUrl").isNullOrBlank()) { "GENERATED_SCENE_IMAGE_MISSING" }
        return visual!!
    }

    fun downloadSceneVisual(imageUrl: String, destination: java.io.File) {
        fun isPublicHttpsUrl(candidate: URL): Boolean {
            if (!candidate.protocol.equals("https", true) || candidate.host.isBlank() ||
                candidate.port !in listOf(-1, 443) || candidate.host.equals("localhost", true) ||
                candidate.host.endsWith(".local", true) || candidate.host.endsWith(".internal", true)) return false
            return try {
                val addresses = InetAddress.getAllByName(candidate.host)
                addresses.isNotEmpty() && addresses.all { address ->
                        !address.isAnyLocalAddress && !address.isLoopbackAddress &&
                            !address.isLinkLocalAddress && !address.isSiteLocalAddress && !address.isMulticastAddress
                    }
            } catch (_: Exception) { false }
        }
        val authenticatedR2 = imageUrl.startsWith("/v2/scene-visuals/assets/")
        val url = if (authenticatedR2) URL(store.endpoint() + imageUrl) else URL(imageUrl)
        if (!authenticatedR2) require(isPublicHttpsUrl(url)) { "SCENE_VISUAL_HOST_NOT_ALLOWED" }
        val connection = (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 20000
            readTimeout = 60000
            instanceFollowRedirects = !authenticatedR2
            if (authenticatedR2) setRequestProperty("Authorization", "Bearer ${store.token()}")
            setRequestProperty("Accept", "image/jpeg,image/png,image/webp")
            setRequestProperty("User-Agent", "MyEarningAI/1.0")
        }
        try {
            val code = connection.responseCode
            val finalUrl = connection.url
            require(isPublicHttpsUrl(finalUrl)) { "SCENE_VISUAL_REDIRECT_HOST_NOT_ALLOWED" }
            require(code in 200..299) { "SCENE_VISUAL_DOWNLOAD_FAILED_HTTP_$code" }
            val mime = connection.contentType.orEmpty().substringBefore(';').trim().lowercase()
            require(mime in setOf("image/jpeg", "image/png", "image/webp")) { "SCENE_VISUAL_MIME_NOT_ALLOWED" }
            val length = connection.contentLengthLong
            require(length == -1L || length in 1..(15L * 1024L * 1024L)) { "SCENE_VISUAL_FILE_SIZE_INVALID" }
            var total = 0L
            connection.inputStream.use { input ->
                java.io.FileOutputStream(destination).use { output ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        require(total <= 15L * 1024L * 1024L) { "SCENE_VISUAL_FILE_SIZE_INVALID" }
                        output.write(buffer, 0, count)
                    }
                }
            }
            val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeFile(destination.absolutePath, bounds)
            require(total > 20_000L && bounds.outWidth >= 640 && bounds.outHeight >= 360) {
                "SCENE_VISUAL_IMAGE_INVALID"
            }
        } catch (error: Exception) {
            destination.delete()
            throw error
        } finally {
            connection.disconnect()
        }
    }

    fun generateNarration(text: String, voice: String, style: String, language: String): ByteArray {
        require(text.isNotBlank() && text.length <= 5000) { "NARRATION_TEXT_MUST_BE_1_TO_5000_CHARACTERS" }
        val response = request("/v2/narration", "POST", JSONObject()
            .put("text", text)
            .put("voice", voice)
            .put("style", style)
            .put("language", language), true)
        val encoded = response.optString("audioBase64")
        require(encoded.isNotBlank()) { "NARRATION_AUDIO_MISSING" }
        val audio = Base64.decode(encoded, Base64.DEFAULT)
        // Worker accepts at most 16,000,000 Base64 characters (12,000,000 decoded bytes).
        // Keep Android's decoded WAV ceiling aligned with that bounded per-chunk limit.
        require(audio.size > 1024 && audio.size <= 12_000_000) { "NARRATION_AUDIO_SIZE_INVALID" }
        require(audio.size >= 12 && String(audio, 0, 4, Charsets.US_ASCII) == "RIFF" &&
            String(audio, 8, 4, Charsets.US_ASCII) == "WAVE") { "NARRATION_AUDIO_WAV_INVALID" }
        return audio
    }
    fun saveProvider(provider: String, apiKey: String): JSONObject =
        request("/v1/providers", "PUT", JSONObject().put("provider", provider).put("apiKey", apiKey), true)
    fun selectProvider(provider: String, fallbackProvider: String?): JSONObject {
        val body = JSONObject().put("provider", provider)
        if (fallbackProvider != null) body.put("fallbackProvider", fallbackProvider)
        return request("/v1/providers/selection", "PUT", body, true)
    }
    fun testProvider(provider: String? = null): JSONObject {
        val body = JSONObject()
        if (provider != null) body.put("provider", provider)
        return request("/v1/providers/test", "POST", body, true)
    }
    fun deleteProvider(provider: String): JSONObject =
        request("/v1/providers?provider=$provider", "DELETE", null, true)
    fun migrateOwnerData(token: String): JSONObject =
        request("/v2/owner-migration", "POST", JSONObject(), true, mapOf("X-Owner-Migration-Token" to token))
    fun logout(): Boolean {
        var remoteLogoutConfirmed = true
        try {
            if (store.isConfigured()) request("/v1/auth/logout", "POST", JSONObject(), true)
        } catch (_: Exception) {
            remoteLogoutConfirmed = false
        } finally {
            remoteLogoutConfirmed = store.clear() && remoteLogoutConfirmed
        }
        return remoteLogoutConfirmed
    }
    fun health(): JSONObject = request("/health", "GET", null, false)
    fun sequenceOverview(): JSONObject = request("/v2/schedule/overview", "GET", null, true)
    fun scheduleStatus(): String {
        val status = request("/v2/schedule", "GET", null, true)
        val sequential = if (status.optBoolean("sequential", true)) "ON" else "OFF"
        val lines = mutableListOf(
            "Automatic queue: 24/7 continuous • sequential queue: " + sequential,
            "Next studio: " + status.optString("nextStudio", "product")
        )
        val active = status.optBoolean("activeTask", false)
        lines += if (active) "Queue: a task is currently active." else "Queue: no task currently running."
        val task = status.optJSONObject("latestTask")
        if (task != null) {
            val studio = task.optString("studio", "unknown")
            val state = task.optString("status", "unknown")
            val error = task.optString("errorCode")
            lines += "Latest scheduled task: $studio • $state" + if (error.isNotBlank()) " • $error" else ""
        } else {
            lines += "Latest scheduled task: none recorded yet."
        }
        val job = status.optJSONObject("latestJob")
        if (job != null) {
            val error = job.optString("errorCode")
            lines += "Latest generation: " + job.optString("studio") + " • " + job.optString("status") +
                if (error.isNotBlank()) " • $error" else ""
        } else {
            lines += "Latest generation: no job recorded yet."
        }
        return lines.joinToString("\n")
    }
    fun automationPaused(): Boolean = request("/v2/control", "GET", null, true).optBoolean("automationPaused", true)
    fun setAutomationPaused(paused: Boolean): JSONObject = request("/v2/control", "POST", JSONObject().put("paused", paused), true)
    fun emergencyStop(): JSONObject = request("/v2/control", "POST", JSONObject().put("paused", true).put("emergencyStop", true), true)
    fun clearEmergencyStop(): JSONObject = request("/v2/control", "POST", JSONObject().put("paused", true).put("emergencyStop", false).put("clearEmergencyStop", true), true)
    fun tradingIdentityToken(): JSONObject = request(if (BuildConfig.TRADING_STAGING) "/v2/trading/staging/identity-token" else "/v2/trading/identity-token", "POST", JSONObject(), true)
    fun tradingMarket(): JSONObject = request("/v2/trading/market", "GET", null, true)
    fun personalTradingMarket(): JSONObject = request("/v2/trading/personal-market", "GET", null, true)
    fun salesLedger(): JSONObject = request("/v2/sales", "GET", null, true)
    fun publishingConnections(): JSONObject = request("/v2/publishing/connections", "GET", null, true)
    fun gumroadIdentity(): JSONObject = request("/v2/publishing/gumroad/identity", "GET", null, true)
    fun publishingConfiguration(): JSONObject = request("/v2/publishing/configuration", "GET", null, true)
    fun connectYouTube(): JSONObject = request("/v2/publishing/youtube/connect", "POST", JSONObject(), true)
    fun disconnectPublishing(platform: String): JSONObject =
        request("/v2/publishing/connections/$platform", "DELETE", null, true)
    fun gumroadPublishingStatus(): JSONObject =
        request("/v2/publishing/gumroad/connect", "POST", JSONObject(), true)

    fun gumroadDrafts(): JSONObject = request("/v2/publishing/gumroad/drafts", "GET", null, true)

    fun gumroadProducts(): JSONObject = request("/v2/publishing/gumroad/products", "GET", null, true)
    fun publishingAnalytics(): JSONObject = request("/v2/publishing/analytics", "GET", null, true)

    fun gumroadOptimizationStatus(): JSONObject = request("/v2/product-optimizer/status", "GET", null, true)

    fun optimizeGumroadProduct(productId: String): JSONObject {
        val encodedId = java.net.URLEncoder.encode(productId, "UTF-8").replace("+", "%20")
        return request("/v2/product-optimizer/products/$encodedId/analyze", "POST", JSONObject(), true)
    }

    fun applyGumroadProductOptimization(productId: String, optimization: JSONObject, applyPrice: Boolean, applyTags: Boolean): JSONObject {
        val encodedId = java.net.URLEncoder.encode(productId, "UTF-8").replace("+", "%20")
        val preview = optimization.optJSONObject("buyerPreview") ?: JSONObject()
        val tags = optimization.optJSONArray("tags") ?: JSONArray()
        val bodyTags = JSONArray()
        for (index in 0 until tags.length()) bodyTags.put(tags.optString(index))
        val body = JSONObject()
            .put("title", optimization.optString("title"))
            .put("description", optimization.optString("description"))
            .put("applyPrice", applyPrice)
            .put("applySummary", true)
            .put("customSummary", preview.optString("whatIsIncluded").take(250))
            .put("applyTags", applyTags)
            .put("tags", bodyTags)
        if (applyPrice && !optimization.isNull("suggestedPriceMinor")) {
            body.put("suggestedPriceMinor", optimization.optLong("suggestedPriceMinor"))
        }
        return request(
            "/v2/product-optimizer/products/$encodedId/apply",
            "PUT",
            body,
            true,
            mapOf("X-Product-Update-Confirmed" to "true")
        )
    }

    fun recordProductExportVerification(jobId: String, file: java.io.File): JSONObject {
        require(file.isFile && file.length() in 300..(50L * 1024L * 1024L)) { "PRODUCT_FILE_SIZE_INVALID" }
        val connection = (URL(store.endpoint() + "/v2/jobs/$jobId/export-verification").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 30000
            readTimeout = 300000
            doOutput = true
            setFixedLengthStreamingMode(file.length())
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Content-Type", "application/zip")
            setRequestProperty("Authorization", "Bearer ${store.token()}")
        }
        try {
            connection.outputStream.use { output -> file.inputStream().use { input -> input.copyTo(output) } }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val parsed = try { JSONObject(body) } catch (_: Exception) { JSONObject().put("error", "INVALID_SERVER_RESPONSE") }
            if (code !in 200..299) throw IllegalStateException(parsed.optString("error", "Product export verification failed (HTTP $code)."))
            return parsed
        } finally { connection.disconnect() }
    }

    fun createGumroadDraft(jobId: String, file: java.io.File, title: String, description: String, priceMinor: Long): JSONObject {
        require(file.isFile && file.length() in 1..(95L * 1024L * 1024L)) { "PRODUCT_FILE_SIZE_INVALID" }
        require(priceMinor in 1..100000000L) { "PRODUCT_PRICE_INVALID" }
        val connection = (URL(store.endpoint() + "/v2/publishing/gumroad/drafts").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 30000
            readTimeout = 300000
            doOutput = true
            setFixedLengthStreamingMode(file.length())
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Content-Type", "application/zip")
            setRequestProperty("Authorization", "Bearer ${store.token()}")
            setRequestProperty("X-Source-Job-Id", jobId)
            setRequestProperty("X-Product-Name", java.net.URLEncoder.encode(title.take(100), "UTF-8"))
            setRequestProperty("X-Product-Description", java.net.URLEncoder.encode(description.take(5000), "UTF-8"))
            setRequestProperty("X-Product-Price-Minor", priceMinor.toString())
        }
        try {
            connection.outputStream.use { output -> file.inputStream().use { input -> input.copyTo(output) } }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val parsed = try { JSONObject(body) } catch (_: Exception) { JSONObject().put("error", "INVALID_SERVER_RESPONSE") }
            if (code !in 200..299) throw IllegalStateException(parsed.optString("error", "Gumroad draft creation failed (HTTP $code)."))
            return parsed
        } finally { connection.disconnect() }
    }

    fun publishGumroadDraft(draftId: String): JSONObject =
        request("/v2/publishing/gumroad/drafts/$draftId/publish", "POST", JSONObject(), true,
            mapOf("X-Publish-Confirmed" to "true"))

    fun uploadYouTubeVideo(jobId: String, file: java.io.File, title: String, description: String, tags: List<String> = emptyList(), privacy: String = "private"): JSONObject {
        if (!file.exists()) throw IllegalStateException("VIDEO_FILE_MISSING")
        if (!file.isFile) throw IllegalStateException("VIDEO_PATH_NOT_FILE")
        val totalBytes = file.length()
        if (totalBytes <= 0L) throw IllegalStateException("VIDEO_FILE_EMPTY")
        // Keep the existing, already-working Shorts/small-video upload path unchanged.
        if (totalBytes <= 95L * 1024L * 1024L) return uploadYouTubeVideoLegacy(jobId, file, title, description, tags, privacy)
        // YouTube supports large resumable uploads. Each media request stays small and
        // uses a 256 KiB-aligned chunk size, avoiding Cloudflare's request-body limit.
        val chunkBytes = 8L * 1024L * 1024L
        require(privacy in setOf("private", "unlisted", "public")) { "INVALID_PRIVACY_STATUS" }
        val metadata = JSONObject()
            .put("sourceJobId", jobId)
            .put("title", title.take(100))
            .put("description", description.take(4500))
            .put("tags", org.json.JSONArray(tags))
            .put("privacy", privacy)
            .put("sizeBytes", totalBytes)
        val started = request("/v2/publishing/youtube/upload/start", "POST", metadata, true,
            mapOf("X-Publish-Confirmed" to "true"))
        if (started.optBoolean("alreadyPublished")) return started
        val uploadUrl = started.optString("uploadUrl")
        val publishId = started.optString("publishId")
        if (uploadUrl.isBlank() || publishId.isBlank()) throw IllegalStateException("YOUTUBE_UPLOAD_SESSION_INVALID")
        val parsedUploadUrl = URL(uploadUrl)
        if (parsedUploadUrl.protocol != "https" || parsedUploadUrl.host !in setOf("youtube.googleapis.com", "www.googleapis.com")) {
            throw IllegalStateException("YOUTUBE_UPLOAD_SESSION_INVALID")
        }

        // A status query before sending bytes recovers the server-acknowledged
        // offset when the app was closed or the network dropped during a prior run.
        var offset = 0L
        var finalVideoId: String? = null
        val initialStatus = queryYouTubeUploadStatus(uploadUrl, totalBytes)
        when (initialStatus.first) {
            308 -> offset = parseYouTubeUploadOffset(initialStatus.third, 0L)
            200, 201 -> {
                val result = try { JSONObject(initialStatus.second) } catch (_: Exception) { JSONObject() }
                finalVideoId = result.optString("id").takeIf { it.isNotBlank() }
                    ?: throw IllegalStateException("YOUTUBE_UPLOAD_RESULT_INVALID")
            }
            404, 410 -> {
                val recovery = request("/v2/publishing/youtube/upload/recover", "POST",
                    JSONObject().put("publishId", publishId), true, mapOf("X-Publish-Confirmed" to "true"))
                if (recovery.optBoolean("expired")) throw IllegalStateException("YOUTUBE_UPLOAD_SESSION_EXPIRED_RETRY_PUBLISH")
                throw IllegalStateException("YOUTUBE_UPLOAD_SESSION_RECOVERY_REQUIRED")
            }
            else -> throw IllegalStateException("YOUTUBE_UPLOAD_SESSION_STATUS_FAILED_HTTP_${initialStatus.first}")
        }
        java.io.RandomAccessFile(file, "r").use { source ->
            while (offset < totalBytes && finalVideoId == null) {
                val length = minOf(chunkBytes, totalBytes - offset).toInt()
                val chunk = ByteArray(length)
                source.seek(offset)
                source.readFully(chunk)
                var attempt = 0
                var acknowledged = false
                while (!acknowledged && attempt < 4) {
                    try {
                        val response = sendYouTubeChunk(uploadUrl, chunk, offset, totalBytes)
                        if (response.first == 308) {
                            val next = parseYouTubeUploadOffset(response.third, offset)
                            if (next <= offset && next < totalBytes) throw IllegalStateException("YOUTUBE_UPLOAD_NO_PROGRESS")
                            offset = next
                            acknowledged = true
                        } else if (response.first == 200 || response.first == 201) {
                            val result = try { JSONObject(response.second) } catch (_: Exception) { JSONObject() }
                            finalVideoId = result.optString("id").takeIf { it.isNotBlank() }
                                ?: throw IllegalStateException("YOUTUBE_UPLOAD_RESULT_INVALID")
                            acknowledged = true
                        } else {
                            throw IllegalStateException("YOUTUBE_MEDIA_UPLOAD_FAILED_HTTP_${response.first}")
                        }
                    } catch (error: Exception) {
                        attempt++
                        if (attempt >= 4) throw error
                        val status = queryYouTubeUploadStatus(uploadUrl, totalBytes)
                        if (status.first == 200 || status.first == 201) {
                            val result = try { JSONObject(status.second) } catch (_: Exception) { JSONObject() }
                            finalVideoId = result.optString("id").takeIf { it.isNotBlank() }
                                ?: throw IllegalStateException("YOUTUBE_UPLOAD_RESULT_INVALID")
                            acknowledged = true
                        } else if (status.first == 308) {
                            val next = parseYouTubeUploadOffset(status.third, offset)
                            if (next > offset) {
                                offset = next
                                acknowledged = true
                            }
                        } else {
                            throw error
                        }
                    }
                }
            }
        }
        val videoId = finalVideoId ?: throw IllegalStateException("YOUTUBE_UPLOAD_INCOMPLETE")
        return request("/v2/publishing/youtube/upload/complete", "POST",
            JSONObject().put("publishId", publishId).put("videoId", videoId), true,
            mapOf("X-Publish-Confirmed" to "true"))
    }

    private fun uploadYouTubeVideoLegacy(jobId: String, file: java.io.File, title: String, description: String, tags: List<String>, privacy: String): JSONObject {
        val connection = (URL(store.endpoint() + "/v2/publishing/youtube/publish").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 30000
            readTimeout = 300000
            doOutput = true
            setFixedLengthStreamingMode(file.length())
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Content-Type", "video/mp4")
            setRequestProperty("Authorization", "Bearer ${store.token()}")
            setRequestProperty("X-Source-Job-Id", jobId)
            setRequestProperty("X-Publish-Confirmed", "true")
            setRequestProperty("X-Video-Title", java.net.URLEncoder.encode(title.take(100), "UTF-8"))
            setRequestProperty("X-Video-Description", java.net.URLEncoder.encode(description.take(4500), "UTF-8"))
            setRequestProperty("X-Video-Tags", java.net.URLEncoder.encode(org.json.JSONArray(tags).toString(), "UTF-8"))
            setRequestProperty("X-Video-Privacy", privacy)
        }
        try {
            connection.outputStream.use { output -> file.inputStream().use { input -> input.copyTo(output) } }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val parsed = try { JSONObject(body) } catch (_: Exception) { JSONObject().put("error", "INVALID_SERVER_RESPONSE") }
            if (code !in 200..299) throw IllegalStateException(parsed.optString("error", "YouTube upload failed (HTTP $code)."))
            return parsed
        } finally { connection.disconnect() }
    }

    private fun sendYouTubeChunk(uploadUrl: String, chunk: ByteArray, start: Long, total: Long): Triple<Int, String, String> {
        val end = start + chunk.size - 1
        val connection = (URL(uploadUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "PUT"
            connectTimeout = 30000
            readTimeout = 180000
            doOutput = true
            setFixedLengthStreamingMode(chunk.size)
            setRequestProperty("Content-Type", "video/mp4")
            setRequestProperty("Content-Range", "bytes $start-$end/$total")
        }
        try {
            connection.outputStream.use { it.write(chunk) }
            val code = connection.responseCode
            val body = (if (code in 200..299) connection.inputStream else connection.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            return Triple(code, body, connection.getHeaderField("Range").orEmpty())
        } finally { connection.disconnect() }
    }

    private fun queryYouTubeUploadStatus(uploadUrl: String, total: Long): Triple<Int, String, String> {
        val connection = (URL(uploadUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "PUT"
            connectTimeout = 30000
            readTimeout = 60000
            doOutput = true
            setFixedLengthStreamingMode(0)
            setRequestProperty("Content-Range", "bytes */$total")
        }
        try {
            connection.outputStream.use { }
            val code = connection.responseCode
            val body = (if (code in 200..299) connection.inputStream else connection.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            return Triple(code, body, connection.getHeaderField("Range").orEmpty())
        } finally { connection.disconnect() }
    }

    private fun parseYouTubeUploadOffset(rangeHeader: String, fallbackOffset: Long): Long {
        // YouTube reports the last persisted byte in its Range response header.
        val match = Regex("bytes=0-(\\d+)", RegexOption.IGNORE_CASE).find(rangeHeader)
        return match?.groupValues?.getOrNull(1)?.toLongOrNull()?.plus(1) ?: fallbackOffset
    }

    fun recordSalesEntry(entryType: String, amountMinor: Long, currency: String, channel: String, occurredAt: String, note: String): JSONObject =
        request("/v2/sales", "POST", JSONObject()
            .put("entryType", entryType)
            .put("amountMinor", amountMinor)
            .put("currency", currency.uppercase())
            .put("channel", channel)
            .put("source", "manual")
            .put("occurredAt", occurredAt)
            .put("note", note), true)
    fun shortsPreferences(): JSONObject = request("/v2/shorts/preferences", "GET", null, true)
    fun saveShortsPreferences(durationSeconds: Int, categoryDescription: String, language: String, videoMode: String = "shorts", longDurationMinutes: Int = 5): JSONObject =
        request("/v2/shorts/preferences", "PUT", JSONObject()
            .put("durationSeconds", durationSeconds)
            .put("categoryDescription", categoryDescription)
            .put("language", language)
            .put("videoMode", videoMode)
            .put("longDurationMinutes", longDurationMinutes), true)
    fun publishingHistory(): JSONObject = request("/v2/publishing/history", "GET", null, true)
    fun listJobSummaries(studio: String): List<AgentJob> = parseJobs(request("/v2/jobs?studio=$studio&summary=1", "GET", null, true))
    fun listJobs(studio: String): List<AgentJob> = parseJobs(request("/v2/jobs?studio=$studio", "GET", null, true))
    fun getJob(jobId: String): AgentJob =
        parseJob(request("/v2/jobs/$jobId", "GET", null, true).getJSONObject("job"))
    private fun parseJobs(response: JSONObject): List<AgentJob> {
        val array = response.optJSONArray("jobs") ?: JSONArray()
        return (0 until array.length()).map { parseJob(array.getJSONObject(it)) }
    }
    fun review(jobId: String, approve: Boolean): JSONObject =
        request("/v2/jobs/$jobId/review", "POST", JSONObject().put("decision", if (approve) "approve" else "reject"), true)
    fun deleteJob(jobId: String): JSONObject = request("/v2/jobs/$jobId", "DELETE", null, true)

    private fun request(path: String, method: String, body: JSONObject?, auth: Boolean, extraHeaders: Map<String, String> = emptyMap()): JSONObject {
        check(store.isConfigured() || (!auth && store.endpoint().isNotBlank())) { "Agent connection is not configured." }
        val connection = (URL(store.endpoint() + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15000
            readTimeout = 300000
            setRequestProperty("Accept", "application/json")
            if (auth) setRequestProperty("Authorization", "Bearer ${store.token()}")
            extraHeaders.forEach { (name, value) -> setRequestProperty(name, value) }
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val parsed = try { JSONObject(text) } catch (_: Exception) { JSONObject().put("error", "INVALID_SERVER_RESPONSE") }
            if (code !in 200..299) {
                val error = parsed.optString("error", "Agent request failed (HTTP $code).")
                val diagnostic = parsed.optString("diagnostic")
                val missingConfiguration = parsed.optJSONArray("missingConfiguration")
                val missingNames = if (missingConfiguration == null) emptyList() else (0 until missingConfiguration.length()).map { missingConfiguration.optString(it) }
                val upstreamStatus = parsed.optInt("upstreamStatus", 0)
                val retryAfterSeconds = parsed.optInt("retryAfterSeconds", 0)
                val fluxError = parsed.optString("fluxError")
                val hordeError = parsed.optString("hordeError")
                val providerDiagnostics = parsed.optJSONArray("providerDiagnostics")
                val providerDetails = if (providerDiagnostics == null) emptyList() else
                    (0 until providerDiagnostics.length()).mapNotNull { index ->
                        val item = providerDiagnostics.optJSONObject(index) ?: return@mapNotNull null
                        val scene = item.optInt("sceneIndex", index) + 1
                        val states = listOf("commons", "pixabay", "openverse").mapNotNull { provider ->
                            item.optString(provider).takeIf { it.isNotBlank() && it != "not_checked" }
                                ?.let { "$provider=$it" }
                        }
                        if (states.isEmpty()) null else "Scene $scene: " + states.joinToString(", ")
                    }
                val details = listOfNotNull(
                    diagnostic.takeIf { it.isNotBlank() },
                    missingNames.takeIf { it.isNotEmpty() }?.joinToString(prefix = "Missing Worker config: ", separator = ", "),
                    upstreamStatus.takeIf { it > 0 }?.let { "Provider HTTP $it" },
                    retryAfterSeconds.takeIf { it > 0 }?.let { "Retry after $it seconds" },
                    fluxError.takeIf { it.isNotBlank() }?.let { "FLUX: $it" },
                    hordeError.takeIf { it.isNotBlank() }?.let { "AI Horde: $it" }
                ) + providerDetails.take(3).let { rows ->
                    if (rows.isEmpty()) emptyList() else listOf("Provider diagnostics: " + rows.joinToString(" | "))
                }
                throw IllegalStateException(if (details.isNotEmpty()) "$error:${details.joinToString("; ")}" else error)
            }
            return parsed
        } finally { connection.disconnect() }
    }

    private fun parseJob(value: JSONObject): AgentJob = AgentJob(
        id = value.optString("id"),
        studio = value.optString("studio"),
        status = value.optString("status"),
        title = value.optString("title"),
        summary = value.optString("summary"),
        artifact = value.optJSONObject("artifact"),
        reviewDecision = value.optString("reviewDecision").trim().let { decision -> if (decision.isBlank() || decision.equals("null", ignoreCase = true)) "" else decision },
        errorCode = value.optString("errorCode")
    )
}