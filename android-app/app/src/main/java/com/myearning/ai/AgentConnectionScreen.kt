package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors

@Composable
fun AgentConnectionScreen(back: () -> Unit) {
    val context = LocalContext.current
    val clipboardManager = LocalClipboardManager.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var endpoint by remember { mutableStateOf(store.endpoint().ifBlank { "https://myearning-ai-backend.digitalhisaab-app.workers.dev" }) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var apiKey by remember { mutableStateOf("") }
    var registerMode by remember { mutableStateOf(false) }
    var pendingVerification by remember { mutableStateOf(false) }
    var provider by remember { mutableStateOf("gemini") }
    var fallbackProvider by remember { mutableStateOf("none") }
    var availableProviders by remember { mutableStateOf(emptyList<String>()) }
    var migrationToken by remember { mutableStateOf("") }
    var ownerPassphrase by remember { mutableStateOf("") }
    var friendOnePassphrase by remember { mutableStateOf("") }
    var friendTwoPassphrase by remember { mutableStateOf("") }
    var accountConnected by remember { mutableStateOf(store.isConfigured()) }
    var configured by remember { mutableStateOf(false) }
    var backendReady by remember { mutableStateOf(false) }
    var readinessSummary by remember { mutableStateOf("Readiness will be checked after sign-in.") }
    var accountId by remember { mutableStateOf("") }
    var ownerMigrationStatus by remember { mutableStateOf("Not checked") }
    var legacyGeminiKeyAvailable by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Sign in or create your MyEarning AI account.") }
    var statusColor by remember { mutableStateOf(false) }
    var youtubeConnected by remember { mutableStateOf(false) }
    var youtubeLabel by remember { mutableStateOf("Not connected") }
    var gumroadConnected by remember { mutableStateOf(false) }

    // Refresh server-derived status; never cache or display provider key material.
    fun refreshReadiness() {
        val readiness = api.readiness()
        accountId = readiness.optJSONObject("account")?.optString("id").orEmpty()
        val providerReady = readiness.optJSONObject("provider")?.optBoolean("configured") == true
        val automation = readiness.optJSONObject("automation")
        val paused = automation?.optBoolean("paused") != false
        val emergencyStop = automation?.optBoolean("emergencyStop") == true
        val backend = readiness.optJSONObject("backend")
        val encryptionReady = backend?.optBoolean("encryptionKeyValid") == true
        val ready = readiness.optBoolean("readyForGeneration")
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
        Handler(Looper.getMainLooper()).post {
            youtubeConnected = nextYoutubeConnected
            gumroadConnected = nextGumroadConnected
            youtubeLabel = nextYoutubeLabel
        }
    }

    fun runTask(action: () -> String) {
        busy = true
        executor.execute {
            var sessionExpired = false
            val result = try { action() } catch (error: Exception) {
                if (error.message == "UNAUTHORIZED") {
                    store.clear()
                    sessionExpired = true
                }
                val detail = when (error.message) {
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
                    "UNAUTHORIZED" -> "Your session expired. Please sign in again."
                    else -> error.message ?: "Request failed."
                }
                "Error: " + detail
            }
            Handler(Looper.getMainLooper()).post {
                if (sessionExpired) {
                    accountConnected = false
                    configured = false
                    availableProviders = emptyList()
                    apiKey = ""
                    message = "Your session expired. Sign in again to reconnect your private account."
                } else {
                    message = result
                }
                statusColor = !sessionExpired && !result.startsWith("Error:")
                busy = false
            }
        }
    }

    LaunchedEffect(Unit) {
        if (store.isConfigured()) {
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
                "Signed in. " + if (configured) "Your AI provider is configured." else "Add your Gemini free-tier API key."
            }
        }
    }

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            TextButton(onClick = back) { Text("←  Back") }
            Text("MyEarning AI Account", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Each account has its own private workspace, automation settings and AI provider key.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (!accountConnected) {
            item {
                OutlinedTextField(
                    value = endpoint, onValueChange = { endpoint = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("HTTPS Worker URL") }, singleLine = true
                )
                OutlinedTextField(
                    value = email, onValueChange = { email = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Email address") }, singleLine = true
                )
                OutlinedTextField(
                    value = password, onValueChange = { password = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Password (12–128 characters)") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                Text(
                    "Create an account with an email address you control. Verify the email before signing in. Password reset links expire after one hour.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { registerMode = false }) { Text(if (!registerMode) "✓ Sign in" else "Sign in") }
                    TextButton(onClick = { registerMode = true }) { Text(if (registerMode) "✓ Create account" else "Create account") }
                }
                Button(
                    enabled = !busy && endpoint.startsWith("https://") && email.contains("@") && password.length >= 12,
                    onClick = {
                        runTask {
                            val result = api.authenticate(endpoint, email, password, registerMode)
                            password = ""
                            if (registerMode && result.optBoolean("verificationRequired")) {
                                pendingVerification = true
                                "Account created. Check your inbox and open the verification link before signing in."
                            } else {
                                pendingVerification = false
                                accountConnected = true
                                val health = api.health()
                                if (!health.optBoolean("ok")) throw IllegalStateException("The agent service did not respond.")
                                backendReady = health.optBoolean("configured")
                                val saved = api.providerStatus()
                                provider = saved.optString("provider", "gemini").ifBlank { "gemini" }
                                configured = saved.optBoolean("configured")
                                fallbackProvider = saved.optString("fallbackProvider", "none").ifBlank { "none" }
                                val available = saved.optJSONArray("availableProviders")
                                availableProviders = if (available == null) emptyList() else (0 until available.length()).map { available.getString(it) }
                                refreshReadiness()
                                refreshPublishing()
                                AgentSyncScheduler.ensureScheduled(context)
                                "Signed in. " + if (configured) "Your AI provider is ready." else "Now add your Gemini free-tier API key."
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (busy) "Please wait…" else if (registerMode) "Create account" else "Sign in") }
                if (!registerMode || pendingVerification) {
                    TextButton(
                        enabled = !busy && endpoint.startsWith("https://") && email.contains("@"),
                        onClick = { runTask {
                            store.setEndpoint(endpoint)
                            api.resendVerification(email)
                            pendingVerification = true
                            "If this account still needs verification, a fresh email has been sent."
                        } }
                    ) { Text("Resend verification email") }
                }
                if (!registerMode) {
                    TextButton(
                        enabled = !busy && endpoint.startsWith("https://") && email.contains("@"),
                        onClick = { runTask {
                            store.setEndpoint(endpoint)
                            api.requestPasswordReset(email)
                            "If a verified account exists, a password reset email has been sent."
                        } }
                    ) { Text("Forgot password?") }
                }
            }
        } else {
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
                        Text("Agent readiness", fontWeight = FontWeight.Bold)
                        Text(readinessSummary, color = if (readinessSummary.startsWith("Ready")) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                        Text("Original owner data migration: " + ownerMigrationStatus, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            item {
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
                Divider()
                Text("One-time three-account passphrase setup", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Text(
                    "Owner account se sign in karke teen alag passphrases yahan set karein. Iske liye existing Owner migration token chahiye. Passphrases sirf salted PBKDF2 hashes ke roop mein save hongi.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                OutlinedTextField(
                    value = ownerPassphrase, onValueChange = { ownerPassphrase = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Owner passphrase") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                OutlinedTextField(
                    value = friendOnePassphrase, onValueChange = { friendOnePassphrase = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Friend 1 passphrase") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                OutlinedTextField(
                    value = friendTwoPassphrase, onValueChange = { friendTwoPassphrase = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Friend 2 passphrase") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                Button(
                    enabled = !busy && backendReady && migrationToken.length >= 32 &&
                        ownerPassphrase.length >= 24 && friendOnePassphrase.length >= 24 &&
                        friendTwoPassphrase.length >= 24,
                    onClick = {
                        val phrases = listOf(ownerPassphrase, friendOnePassphrase, friendTwoPassphrase)
                        val token = migrationToken
                        runTask {
                            api.setupPassphrases(phrases, token)
                            Handler(Looper.getMainLooper()).post {
                                ownerPassphrase = ""
                                friendOnePassphrase = ""
                                friendTwoPassphrase = ""
                                migrationToken = ""
                            }
                            "Three private passphrase accounts are now provisioned. Sign out and use the new passphrase screen."
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Provision three private accounts") }
                OutlinedButton(
                    enabled = !busy,
                    onClick = { runTask {
                        api.logout()
                        accountConnected = false
                        configured = false
                        apiKey = ""
                        "Signed out. Your server-side account data remains saved."
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Sign out") }
            }
        }
        if (accountConnected) {
            item {
                Text("Publishing accounts", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text("Har MyEarning AI account ka apna YouTube/Gumroad connection hota hai. Aapke dost apne Google account se connect karenge; aapka OAuth secret unhe nahi dikhega.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("YouTube", fontWeight = FontWeight.Bold)
                        Text(if (youtubeConnected) "Connected: $youtubeLabel" else "Not connected", color = if (youtubeConnected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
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
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Gumroad", fontWeight = FontWeight.Bold)
                        Text(if (gumroadConnected) "Seller account connected" else "Not connected", color = if (gumroadConnected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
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
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Amazon KDP / Google Play Books", fontWeight = FontWeight.Bold)
                        Text("Ready-to-upload book files, cover and listing metadata prepare honge. Account publishing filhaal platform ke official dashboard se manually complete hoga.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        item {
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
