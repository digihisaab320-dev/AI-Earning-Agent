package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import org.json.JSONObject
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@Composable
fun AgentConnectionScreen(back: () -> Unit, reconnect: () -> Unit = {}, refreshPublishingSignal: Int = 0) {
    val context = LocalContext.current
    val clipboardManager = LocalClipboardManager.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var endpoint by remember { mutableStateOf(BuildConfig.AGENT_WORKER_URL) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var apiKey by remember { mutableStateOf("") }
    var registerMode by remember { mutableStateOf(false) }
    var pendingVerification by remember { mutableStateOf(false) }
    var provider by remember { mutableStateOf("gemini") }
    var fallbackProvider by remember { mutableStateOf("none") }
    var availableProviders by remember { mutableStateOf(emptyList<String>()) }
    var migrationToken by remember { mutableStateOf("") }
    var accountConnected by remember { mutableStateOf(store.isConfigured()) }
    var configured by remember { mutableStateOf(false) }
    var backendReady by remember { mutableStateOf(false) }
    var readinessSummary by remember { mutableStateOf("Readiness will be checked after sign-in.") }
    var quotaMonitorSummary by remember { mutableStateOf("Quota status will appear after sign-in.") }
    var providerReadyForGeneration by remember { mutableStateOf(false) }
    var emergencyStopActive by remember { mutableStateOf(false) }
    var automationReady by remember { mutableStateOf(false) }
    var accountId by remember { mutableStateOf("") }
    var ownerMigrationStatus by remember { mutableStateOf("Not checked") }
    var legacyGeminiKeyAvailable by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    // A synchronous guard prevents two adjacent publishing buttons from queuing
    // separate OAuth requests before Compose has recomposed the disabled state.
    val taskRunning = remember { AtomicBoolean(false) }
    var message by remember { mutableStateOf("Sign in or create your MyEarning AI account.") }
    var statusColor by remember { mutableStateOf(false) }
    var youtubeConnected by remember { mutableStateOf(false) }
    var youtubeLabel by remember { mutableStateOf("Not connected") }
    var gumroadConnected by remember { mutableStateOf(false) }
    var gumroadIdentitySummary by remember { mutableStateOf("Gumroad seller identity has not been checked yet.") }
    var youtubeSetupMessage by remember { mutableStateOf("Checking Worker OAuth setup…") }
    var gumroadSetupMessage by remember { mutableStateOf("Checking Worker OAuth setup…") }
    var publishingAnalytics by remember { mutableStateOf(JSONObject()) }
    var analyticsLoaded by remember { mutableStateOf(false) }
    var sessionRejected by remember { mutableStateOf(false) }
    fun formatQuotaMonitor(quota: JSONObject): String {
        val resetRaw = quota.optString("resetAt", "")
        val resetSaudi = try {
            java.time.Instant.parse(resetRaw)
                .atZone(java.time.ZoneId.of("Asia/Riyadh"))
                .format(java.time.format.DateTimeFormatter.ofPattern("dd MMM yyyy, hh:mm a")) + " Saudi time"
        } catch (_: Exception) { "not available" }
        val errorCode = quota.optString("lastErrorCode", "")
        val lastErrorAt = quota.optString("lastErrorAt", "")
        val statusText = when (quota.optString("status", "unknown")) {
            "quota_exhausted" -> "Gemini quota limit response detected. Estimated next daily reset: $resetSaudi. This is not a provider-confirmed countdown."
            "temporary_server_error" -> "Temporary Gemini server error ($errorCode). This is not proof of quota exhaustion. The Worker retries on its next 15-minute Cron."
            "authentication_error" -> "Gemini authentication or project authorization error. Check the key and project access in AI Studio."
            "no_recent_error" -> "No recent provider or quota error recorded. Estimated next daily reset: $resetSaudi."
            else -> "Last provider error: " + errorCode.ifBlank { "unknown" } + ". Estimated next daily reset: $resetSaudi."
        }
        val metric = quota.optString("quotaMetric", "")
        val detail = if (metric.isNotBlank() && metric != "null") " Quota metric: $metric." else ""
        val lastError = if (lastErrorAt.isNotBlank() && lastErrorAt != "null") " Last recorded error: $lastErrorAt." else ""
        return statusText + detail + lastError
    }


    // Refresh server-derived status; never cache or display provider key material.
    fun refreshReadiness() {
        val readiness = api.readiness()
        try {
            quotaMonitorSummary = formatQuotaMonitor(api.quotaMonitor())
        } catch (quotaError: Exception) {
            quotaMonitorSummary = "Quota monitor temporarily unavailable: ${quotaError.message ?: "please retry"}. Account readiness is checked independently."
        }
        accountId = readiness.optJSONObject("account")?.optString("id").orEmpty()
        val providerReady = readiness.optJSONObject("provider")?.optBoolean("configured") == true
        val automation = readiness.optJSONObject("automation")
        val paused = automation?.optBoolean("paused") != false
        val emergencyStop = automation?.optBoolean("emergencyStop") == true
        val backend = readiness.optJSONObject("backend")
        val encryptionReady = backend?.optBoolean("encryptionKeyValid") == true
        val ready = readiness.optBoolean("readyForGeneration")
        providerReadyForGeneration = providerReady && encryptionReady
        emergencyStopActive = emergencyStop
        automationReady = ready
        val blockers = mutableListOf<String>()
        if (!encryptionReady) blockers.add("Backend encryption is not ready")
        if (!providerReady) blockers.add("Add and test your own Gemini free-tier API key")
        if (emergencyStop) blockers.add("Emergency stop is active")
        else if (paused) blockers.add("Automation is paused")
        readinessSummary = if (ready) "Ready for generation. Automation is enabled." else blockers.joinToString(" • ").ifBlank { "Readiness check incomplete." }
        val migration = readiness.optJSONObject("ownerMigration")
        ownerMigrationStatus = if (migration?.optBoolean("completed") == true) "Completed" else "Not performed (only needed to transfer your original owner data)"
        legacyGeminiKeyAvailable = migration?.optBoolean("legacyGeminiKeyAvailable") == true
    }

    fun refreshPublishing() {
        val config = api.publishingConfiguration()
        val youtubeMissing = config.optJSONArray("youtubeMissing")
        val gumroadMissing = config.optJSONArray("gumroadMissing")
        val nextYoutubeSetupMessage = if (config.optBoolean("youtubeConfigured")) "OAuth service configured on Worker." else
            "Worker setup missing: " + (0 until (youtubeMissing?.length() ?: 0)).joinToString(", ") { youtubeMissing!!.optString(it) }.ifBlank { if (!config.optBoolean("encryptionConfigured")) "USER_CREDENTIALS_ENCRYPTION_KEY" else "unknown configuration" }
        val nextGumroadSetupMessage = if (config.optBoolean("gumroadConfigured")) "OAuth service configured on Worker." else
            "Worker setup missing: " + (0 until (gumroadMissing?.length() ?: 0)).joinToString(", ") { gumroadMissing!!.optString(it) }.ifBlank { if (!config.optBoolean("encryptionConfigured")) "USER_CREDENTIALS_ENCRYPTION_KEY" else "unknown configuration" }
        val response = api.publishingConnections()
        val rows = response.optJSONArray("connections") ?: org.json.JSONArray()
        var nextYoutubeConnected = false
        var nextGumroadConnected = false
        var nextYoutubeLabel = "Not connected"
        for (index in 0 until rows.length()) {
            val row = rows.optJSONObject(index) ?: continue
            when (row.optString("platform")) {
                "youtube" -> {
                    nextYoutubeConnected = row.optString("status") == "active"
                    nextYoutubeLabel = row.optString("label").ifBlank { row.optString("accountId") }
                }
                "gumroad" -> nextGumroadConnected = row.optString("status") == "active"
            }
        }
        var nextGumroadIdentitySummary = if (nextGumroadConnected) "Checking connected seller identity…" else "No Gumroad seller account connected."
        if (nextGumroadConnected) {
            nextGumroadIdentitySummary = try {
                val identity = api.gumroadIdentity()
                if (identity.optBoolean("verified")) {
                    val name = identity.optString("name").ifBlank { "Gumroad seller" }
                    val emailAddress = identity.optString("email")
                    val profileUrl = identity.optString("profileUrl")
                    buildString {
                        append("Verified account: ").append(name)
                        if (emailAddress.isNotBlank()) append("\nEmail: ").append(emailAddress)
                        if (profileUrl.isNotBlank()) append("\nStore/profile: ").append(profileUrl)
                    }
                } else {
                    val reason = identity.optString("error", "GUMROAD_IDENTITY_NOT_VERIFIED")
                    when (reason) {
                        "GUMROAD_IDENTITY_MISMATCH" -> "Identity mismatch: the live Gumroad seller does not match the account originally connected. Reconnect the intended seller account. Publishing is blocked."
                        "GUMROAD_REAUTHORIZATION_REQUIRED" -> "Gumroad authorization expired. Reconnect the intended seller account before publishing."
                        else -> "Gumroad account identity could not be verified ($reason). Publishing is blocked until verification succeeds."
                    }
                }
            } catch (error: Exception) {
                "Could not verify Gumroad seller identity: ${error.message ?: "please retry"}. Publishing remains blocked until verified."
            }
        }
        Handler(Looper.getMainLooper()).post {
            youtubeConnected = nextYoutubeConnected
            gumroadConnected = nextGumroadConnected
            youtubeLabel = nextYoutubeLabel
            youtubeSetupMessage = nextYoutubeSetupMessage
            gumroadSetupMessage = nextGumroadSetupMessage
            gumroadIdentitySummary = nextGumroadIdentitySummary
        }
    }

    fun refreshPublishingAnalytics() {
        try {
            val snapshot = api.publishingAnalytics()
            Handler(Looper.getMainLooper()).post {
                publishingAnalytics = snapshot
                analyticsLoaded = true
            }
        } catch (error: Exception) {
            Handler(Looper.getMainLooper()).post {
                publishingAnalytics = JSONObject()
                    .put("youtube", JSONObject().put("status", "unavailable").put("error", error.message ?: "Request failed"))
                    .put("gumroad", JSONObject().put("status", "unavailable").put("error", error.message ?: "Request failed"))
                analyticsLoaded = true
            }
        }
    }

    fun runTask(action: () -> String) {
        if (!taskRunning.compareAndSet(false, true)) return
        busy = true
        executor.execute {
            var sessionExpired = false
            val result = try { action() } catch (error: Exception) {
                if (error.message?.startsWith("UNAUTHORIZED:") == true || error.message == "UNAUTHORIZED") {
                    // Keep the encrypted device session and trusted-device marker.
                    // A rejected server session must not silently erase local trust on app restart.
                    sessionExpired = true
                }
                val errorCode = error.message?.substringBefore(':')
                val detail = when (errorCode) {
                    "EMAIL_NOT_VERIFIED" -> "Please verify your email using the link sent to your inbox, then sign in."
                    "EMAIL_DELIVERY_NOT_CONFIGURED" -> "Email delivery is not configured by the service administrator yet."
                    "EMAIL_DELIVERY_FAILED" -> "The email could not be sent. Please try again later."
                    "PRIVATE_ACCOUNT_ALLOWLIST_NOT_CONFIGURED" -> "Private account invitations are not configured. Contact the account owner."
                    "INVITE_ONLY_ACCOUNT" -> "This email address has not been invited to MyEarning AI."
                    "TRUSTED_ACCOUNT_LIMIT_REACHED" -> "All three private account slots are already in use."
                    "ACCOUNT_UNAVAILABLE" -> "An account already exists for this email. Try signing in or resetting its password."
                    "ACCOUNT_CREATE_FAILED" -> "The account could not be created. Please try again later."
                    "RATE_LIMITED_TRY_LATER" -> "Too many attempts. Wait a little while before trying again."
                    "OWNER_SETUP_NOT_CONFIGURED" -> "Owner setup token Worker par configured nahi hai."
                    "INVALID_OWNER_MIGRATION_TOKEN" -> "Owner setup token match nahi hua."
                    "OWNER_ACCOUNT_STATE_UNEXPECTED" -> "Existing accounts expected state mein nahi hain; safety ke liye koi data change nahi kiya."
                    "PASSPHRASE_SETUP_ALREADY_COMPLETED" -> "Three-account setup pehle hi complete ho chuka hai."
                    "PASSPHRASES_MUST_BE_UNIQUE" -> "Teenon passphrases alag honi chahiye."
                    "THREE_VALID_PASSPHRASES_REQUIRED" -> "Har passphrase kam se kam 24 characters ki honi chahiye."
                    "PASSPHRASE_SETUP_FAILED" -> "Setup complete nahi hua. Koi account active assume na karein; dobara status check karein."
                    "AUTH_TEMPORARILY_UNAVAILABLE" -> "Backend update ya database temporarily unavailable hai. Thodi der baad try karein."
                    "PASSWORD_MUST_BE_12_TO_128_CHARACTERS" -> "Use a password between 12 and 128 characters."
                    "INVALID_EMAIL" -> "Enter a valid email address."
                    "INVALID_EMAIL_OR_PASSWORD" -> "Email or password is incorrect."
                    "PROVIDER_AUTH_FAILED" -> "Gemini ne API key reject kar di. API key aur Google AI Studio project access check karein."
                    "PROVIDER_QUOTA_EXCEEDED" -> "Gemini free-tier quota abhi exhaust hai. Quota reset hone tak generation pause rahegi."
                    "PROVIDER_NETWORK_ERROR" -> "Backend Gemini API tak connect nahi kar paaya. Thodi der baad dobara test karein."
                    "GEMINI_MODEL_INVALID" -> "Backend mein Gemini model setting invalid hai; administrator ko model name check karna hoga."
                    "PROVIDER_REQUEST_FAILED" -> "Gemini request fail hui (${error.message?.substringAfter(':') ?: "unknown status"}). Model setting aur API access check karein."
                    "UNAUTHORIZED" -> "Your session expired. Please sign in again."
                    else -> error.message ?: "Request failed."
                }
                "Error: " + detail
            }
            Handler(Looper.getMainLooper()).post {
                if (sessionExpired) {
                    sessionRejected = true
                    val diagnostic = result.substringAfter("Error: UNAUTHORIZED:", "").substringBefore("\n")
                    message = if (diagnostic.isNotBlank()) {
                        "Server rejected saved session. Diagnostic: $diagnostic. Device login remains saved."
                    } else {
                        "The server rejected the saved session. Your device login is still saved; reconnect only if account features need it."
                    }
                } else {
                    sessionRejected = false
                    message = result
                }
                statusColor = !sessionExpired && !result.startsWith("Error:")
                busy = false
                taskRunning.set(false)
            }
        }
    }

    LaunchedEffect(Unit) {
        if (store.isConfigured() && refreshPublishingSignal == 0) {
            runTask {
                val health = api.health()
                if (!health.optBoolean("ok")) throw IllegalStateException("Agent service is unavailable.")
                backendReady = health.optBoolean("configured")
                val saved = api.providerStatus()
                provider = saved.optString("provider", "gemini").ifBlank { "gemini" }
                configured = saved.optBoolean("configured")
                fallbackProvider = saved.optString("fallbackProvider", "none").ifBlank { "none" }
                val available = saved.optJSONArray("availableProviders")
                availableProviders = if (available == null) emptyList() else (0 until available.length()).map { available.getString(it) }
                refreshReadiness()
                refreshPublishing()
                refreshPublishingAnalytics()
                "Signed in. " + if (configured) "Your AI provider is configured." else "Add your Gemini free-tier API key."
            }
        }
    }

    LaunchedEffect(refreshPublishingSignal) {
        if (refreshPublishingSignal > 0 && store.isConfigured()) {
            runTask {
                refreshPublishing()
                refreshPublishingAnalytics()
                "YouTube and Gumroad connection status refreshed after returning from authorization."
            }
        }
    }

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                TextButton(onClick = back) { Text("←  Back") }
                Text("MyEarning AI Account", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                Text("Each account has its own private workspace, automation settings and AI provider key.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (!accountConnected) {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Passphrase sign-in required", fontWeight = FontWeight.Bold)
                        Text("Your session has expired. Close and reopen MyEarning AI, then enter your private passphrase to reconnect this account.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        OutlinedButton(onClick = back, modifier = Modifier.fillMaxWidth()) { Text("Back") }
                    }
                }
            }
        } else {
            if (sessionRejected) {
                item {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Server session needs reconnection", fontWeight = FontWeight.Bold)
                            Text("Your saved device login has not been erased. Re-enter your passphrase only if you want to reconnect this account now.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Button(onClick = reconnect, modifier = Modifier.fillMaxWidth()) { Text("Reconnect account") }
                        }
                    }
                }
            }
            item {
                Card {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Account connected", fontWeight = FontWeight.Bold)
                        Text("Your session token is protected by Android Keystore. Your password is not saved.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                        if (accountId.isNotBlank()) {
                            Text("Personal feed account ID: $accountId", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = { clipboardManager.setText(AnnotatedString(accountId)) }) {
                                Text("Copy personal feed account ID")
                            }
                        }
                        if (!backendReady) {
                            Text("Server-side API-key encryption is not configured yet. You can sign in, but provider keys cannot be saved until the backend administrator completes setup.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
            item {
                Card {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Gemini quota monitor", fontWeight = FontWeight.Bold)
                        Text(quotaMonitorSummary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("Daily reset is estimated from midnight Pacific Time and converted to Saudi time. Gemini does not reliably expose exact remaining RPM/TPM/RPD usage. API keys in the same Google Cloud project share quota.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("Important: the Worker cannot verify Google Cloud Billing status. Before enabling generation, confirm the selected Google project has no billing account and AI Studio shows Free Tier. The app never enables billing.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        OutlinedButton(enabled = !busy, onClick = { runTask { quotaMonitorSummary = formatQuotaMonitor(api.quotaMonitor()); "Gemini quota monitor refreshed." } }, modifier = Modifier.fillMaxWidth()) { Text("Refresh quota status") }
                    }
                }
            }
            item {
                Card {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Agent readiness", fontWeight = FontWeight.Bold)
                        Text(readinessSummary, color = if (readinessSummary.startsWith("Ready")) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        Text("Original owner data migration: " + ownerMigrationStatus, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (!automationReady && !emergencyStopActive) {
                            if (!providerReadyForGeneration) {
                                Text(
                                    "Automation can be resumed now, but generation will wait until Gemini and backend encryption are ready.",
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            Button(
                                enabled = !busy,
                                onClick = { runTask {
                                    api.setAutomationPaused(false)
                                    refreshReadiness()
                                    "Automation resume requested for this account. Generation still requires a configured Gemini free-tier key; publishing always requires your approval."
                                } },
                                modifier = Modifier.fillMaxWidth()
                            ) { Text("Enable automation") }
                        } else if (emergencyStopActive) {
                            Text("Emergency stop is active. Clear it in Settings before enabling automation.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                        }
                        OutlinedButton(
                            enabled = !busy && accountConnected,
                            onClick = { runTask { refreshReadiness(); "Server readiness status refreshed." } },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text("Refresh readiness") }
                    }
                }
            }
            item(key = "provider_and_owner_migration_controls") {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("AI provider — zero-cost mode", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(
                    "Automatic generation uses Google Gemini free tier only. OpenAI API is disabled because it may become paid when free credits end. Do not use a Google project with Cloud Billing enabled.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall
                )
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    RadioButton(selected = true, onClick = { provider = "gemini"; fallbackProvider = "none" })
                    Text("Google Gemini (free tier only)")
                }
                Button(
                    enabled = !busy && backendReady && availableProviders.contains("gemini"),
                    onClick = { runTask {
                        provider = "gemini"
                        fallbackProvider = "none"
                        api.selectProvider("gemini", null)
                        "Gemini is selected. OpenAI automatic usage remains disabled."
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Use Gemini only") }
                OutlinedTextField(
                    value = apiKey, onValueChange = { apiKey = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Your Gemini free-tier API key") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                Button(
                    enabled = !busy && backendReady && apiKey.length >= 20,
                    onClick = {
                        val submittedKey = apiKey
                        runTask {
                            api.saveProvider("gemini", submittedKey)
                            val saved = api.providerStatus()
                            val available = saved.optJSONArray("availableProviders")
                            availableProviders = if (available == null) emptyList() else (0 until available.length()).map { available.getString(it) }
                            configured = saved.optBoolean("configured")
                            fallbackProvider = saved.optString("fallbackProvider", "none").ifBlank { "none" }
                            apiKey = ""
                            refreshReadiness()
                            "API key encrypted and saved. Available providers: " + availableProviders.joinToString(", ").ifBlank { "none" } + "."
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Save API key securely") }
                OutlinedButton(
                    enabled = !busy && configured,
                    onClick = { runTask {
                        val result = api.testProvider("gemini")
                        "Connection successful: " + result.optString("provider", provider).uppercase() + " is ready."
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Test provider connection") }
                OutlinedButton(
                    enabled = !busy && configured,
                    onClick = { runTask {
                        api.deleteProvider("gemini")
                        val saved = api.providerStatus()
                        provider = saved.optString("provider", "gemini").ifBlank { "gemini" }
                        fallbackProvider = saved.optString("fallbackProvider", "none").ifBlank { "none" }
                        val available = saved.optJSONArray("availableProviders")
                        availableProviders = if (available == null) emptyList() else (0 until available.length()).map { available.getString(it) }
                        configured = saved.optBoolean("configured")
                        apiKey = ""
                        "Saved Gemini API key deleted. OpenAI keys, if any, are not used for automatic generation."
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Delete saved API key") }
                Text("Owner-only data migration", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Text("Use this only on your original owner account to copy existing automation data and preserve your old records.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(
                    value = migrationToken, onValueChange = { migrationToken = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Owner migration token") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                Button(
                    enabled = !busy && backendReady && (configured || legacyGeminiKeyAvailable) && migrationToken.length >= 32,
                    onClick = {
                        val submittedToken = migrationToken
                        runTask {
                            val result = api.migrateOwnerData(submittedToken)
                            migrationToken = ""
                            refreshReadiness()
                            val counts = result.optJSONObject("migrated")
                            "Owner data copied safely. Jobs: " + (counts?.optInt("jobs") ?: 0) +
                                ", tasks: " + (counts?.optInt("scheduledTasks") ?: 0) +
                                ". Legacy data remains preserved."
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Migrate existing owner data") }
                OutlinedButton(
                    enabled = !busy,
                    onClick = { runTask {
                        val signOutConfirmed = api.logout()
                        val localSessionRemains = store.isConfigured()
                        accountConnected = localSessionRemains
                        configured = localSessionRemains
                        if (!localSessionRemains) {
                            apiKey = ""
                            if (signOutConfirmed) {
                                "Signed out. Your server-side account data remains saved."
                            } else {
                                "Signed out on this device, but Agent server logout could not be confirmed. Any remaining Agent session is time-limited and will expire server-side."
                            }
                        } else {
                            // Keep this account screen available so the owner can retry
                            // Trading revocation. Do not switch identities while cleanup is pending.
                            "Sign-out cleanup is incomplete. Keep this account selected and retry Sign out; do not switch accounts until Trading revocation is confirmed. The copied Trading token may remain valid until its 15-minute expiry."
                        }
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Sign out") }
                }
            }
        }
        if (accountConnected) {
            item {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Publishing accounts", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    Text("Har MyEarning AI account ka apna YouTube/Gumroad connection hota hai. Aapke dost apne Google account se connect karenge; aapka OAuth secret unhe nahi dikhega.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            item(key = "publishing_youtube_card") {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("YouTube", fontWeight = FontWeight.Bold)
                        Text(if (youtubeConnected) "Connected: $youtubeLabel" else "Not connected", color = if (youtubeConnected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(youtubeSetupMessage, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Button(enabled = !busy, onClick = { runTask {
                            val response = api.connectYouTube()
                            val authUrl = response.optString("authorizationUrl")
                            if (!authUrl.startsWith("https://accounts.google.com/")) error("INVALID_GOOGLE_AUTH_URL")
                            Handler(Looper.getMainLooper()).post {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(authUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                            }
                            "Google sign-in opened. Apna YouTube channel choose karke requested permission allow karein; phir yahan Refresh connections dabayein."
                        } }, modifier = Modifier.fillMaxWidth()) { Text(if (youtubeConnected) "Reconnect YouTube" else "Connect YouTube") }
                        if (youtubeConnected) OutlinedButton(enabled = !busy, onClick = { runTask {
                            api.disconnectPublishing("youtube")
                            refreshPublishing()
                            "YouTube disconnected from this MyEarning AI account."
                        } }, modifier = Modifier.fillMaxWidth()) { Text("Disconnect YouTube") }
                        OutlinedButton(enabled = !busy, onClick = { runTask {
                            refreshPublishing()
                            "Publishing connection status refreshed."
                        } }, modifier = Modifier.fillMaxWidth()) { Text("Refresh connections") }
                    }
                }
            }
            item(key = "publishing_gumroad_card") {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Gumroad", fontWeight = FontWeight.Bold)
                        Text(if (gumroadConnected) "Seller account connected" else "Not connected", color = if (gumroadConnected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(gumroadIdentitySummary, style = MaterialTheme.typography.bodySmall, color = if (gumroadConnected && gumroadIdentitySummary.startsWith("Verified account:")) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("MyEarning AI verifies the live seller identity before creating a product draft or publishing it.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(gumroadSetupMessage, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("Har user apna Gumroad seller account OAuth se connect karega. Product draft approval ke baad create hoga; public sale ke liye alag confirmation rahegi.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Button(enabled = !busy, onClick = { runTask {
                            val response = api.gumroadPublishingStatus()
                            val authUrl = response.optString("authorizationUrl")
                            if (!authUrl.startsWith("https://gumroad.com/oauth/")) error("INVALID_GUMROAD_AUTH_URL")
                            Handler(Looper.getMainLooper()).post {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(authUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                            }
                            "Gumroad sign-in opened. Apne seller account ko authorize karein, phir Refresh connections dabayein."
                        } }, modifier = Modifier.fillMaxWidth()) { Text(if (gumroadConnected) "Reconnect Gumroad" else "Connect Gumroad") }
                        if (gumroadConnected) OutlinedButton(enabled = !busy, onClick = { runTask {
                            api.disconnectPublishing("gumroad")
                            refreshPublishing()
                            "Gumroad disconnected from this MyEarning AI account."
                        } }, modifier = Modifier.fillMaxWidth()) { Text("Disconnect Gumroad") }
                        OutlinedButton(enabled = !busy, onClick = { runTask {
                            refreshPublishing()
                            "Publishing connection status refreshed."
                        } }, modifier = Modifier.fillMaxWidth()) { Text("Refresh connections") }
                    }
                }
            }
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Amazon KDP / Google Play Books", fontWeight = FontWeight.Bold)
                        Text("Ready-to-upload book files, cover and listing metadata prepare honge. Account publishing filhaal platform ke official dashboard se manually complete hoga.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        item {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                message,
                color = if (statusColor) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
            )
            Text(
                "Security: API keys are encrypted on the server and never returned to the app. Each user's jobs and settings are accessed with that user's session only. Gemini generation is blocked unless the backend confirms free-tier-only mode. Never enable Google Cloud Billing for this key; if the free quota runs out, generation pauses.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            }
        }
    }
}


@Composable
fun PublishingPerformanceScreen(back: () -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var analytics by remember { mutableStateOf(JSONObject()) }
    var loaded by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf(if (store.isConfigured()) "Performance has not been loaded yet." else "Connect your account in More → Account & AI to view private publishing performance.") }

    fun refresh() {
        if (!store.isConfigured()) {
            message = "Connect your account in More → Account & AI to view private publishing performance."
            return
        }
        if (loading) return
        loading = true
        executor.execute {
            try {
                val snapshot = api.publishingAnalytics()
                Handler(Looper.getMainLooper()).post {
                    analytics = snapshot
                    loaded = true
                    loading = false
                    message = "Publishing performance snapshot refreshed."
                }
            } catch (error: Exception) {
                Handler(Looper.getMainLooper()).post {
                    loading = false
                    message = "Performance unavailable: " + (error.message ?: "Please retry.")
                }
            }
        }
    }

    DisposableEffect(executor) { onDispose { executor.shutdownNow() } }
    LaunchedEffect(store.isConfigured()) { refresh() }

    LazyColumn(
        modifier = androidx.compose.ui.Modifier.fillMaxSize(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
        verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(10.dp)
    ) {
        item {
            TextButton(onClick = back) { Text("← Home") }
            Text("Publishing Performance", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Private, account-scoped snapshots from your connected YouTube channel and Gumroad seller account.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(message, style = MaterialTheme.typography.bodySmall)
                    Button(onClick = { refresh() }, enabled = store.isConfigured() && !loading, modifier = Modifier.fillMaxWidth()) {
                        if (loading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Text("↻", style = MaterialTheme.typography.titleMedium)
                        Spacer(Modifier.width(8.dp))
                        Text(if (loading) "Refreshing…" else if (loaded) "Refresh performance" else "Load performance")
                    }
                }
            }
        }
        item {
            Card {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val youtube = analytics.optJSONObject("youtube") ?: JSONObject()
                    val videos = youtube.optJSONArray("videos") ?: org.json.JSONArray()
                    Text("YouTube", fontWeight = FontWeight.SemiBold)
                    when (youtube.optString("status", "not_loaded")) {
                        "available" -> {
                            if (videos.length() == 0) Text("No published videos found yet.", style = MaterialTheme.typography.bodySmall)
                            for (index in 0 until minOf(videos.length(), 5)) {
                                val video = videos.optJSONObject(index) ?: continue
                                Text(video.optString("title", "Published video"), fontWeight = FontWeight.Medium)
                                Text("Views: ${if (video.isNull("views")) "—" else video.optLong("views").toString()}  •  Likes: ${if (video.isNull("likes")) "—" else video.optLong("likes").toString()}  •  Comments: ${if (video.isNull("comments")) "—" else video.optLong("comments").toString()}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                TextButton(onClick = {
                                    val link = video.optString("videoUrl")
                                    if (link.startsWith("https://www.youtube.com/")) context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)))
                                }) { Text("Open video") }
                            }
                            Text(youtube.optString("note", "Basic video statistics only. Audience retention, impressions and click-through rate are not available here."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        "no_published_videos" -> Text("No published YouTube videos to measure yet.", style = MaterialTheme.typography.bodySmall)
                        "not_connected" -> Text("Connect YouTube in More → Account & AI to view performance.", style = MaterialTheme.typography.bodySmall)
                        else -> Text("YouTube metrics unavailable: " + youtube.optString("error", "Refresh to retry."), style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        item {
            Card {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val gumroad = analytics.optJSONObject("gumroad") ?: JSONObject()
                    val products = gumroad.optJSONArray("products") ?: org.json.JSONArray()
                    Text("Gumroad", fontWeight = FontWeight.SemiBold)
                    when (gumroad.optString("status", "not_loaded")) {
                        "available" -> {
                            if (products.length() == 0) Text("No Gumroad products returned by the connected seller account.", style = MaterialTheme.typography.bodySmall)
                            for (index in 0 until minOf(products.length(), 5)) {
                                val product = products.optJSONObject(index) ?: continue
                                val cents = product.optLong("salesUsdCents", 0L)
                                Text(product.optString("name", "Product"), fontWeight = FontWeight.Medium)
                                Text("Sales: ${product.optLong("salesCount", 0L)}  •  Gross USD: $${String.format(java.util.Locale.US, "%.2f", cents / 100.0)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Text(gumroad.optString("note", "Sales totals only; traffic, conversion and customer satisfaction are not inferred."), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        "not_connected" -> Text("Connect Gumroad in More → Account & AI to view product sales.", style = MaterialTheme.typography.bodySmall)
                        else -> Text("Gumroad metrics unavailable: " + gumroad.optString("error", "Refresh to retry."), style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        item {
            Text("These are current snapshots, not historical trends. Audience retention, impressions, click-through rate, customer reviews and conversion rate are not shown unless a supported data source provides them.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
