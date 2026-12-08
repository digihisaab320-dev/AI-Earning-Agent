package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors

@Composable
fun AgentConnectionScreen(back: () -> Unit) {
    val context = LocalContext.current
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
    var accountConnected by remember { mutableStateOf(store.isConfigured()) }
    var configured by remember { mutableStateOf(false) }
    var backendReady by remember { mutableStateOf(false) }
    var readinessSummary by remember { mutableStateOf("Readiness will be checked after sign-in.") }
    var ownerMigrationStatus by remember { mutableStateOf("Not checked") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Sign in or create your MyEarning AI account.") }
    var statusColor by remember { mutableStateOf(false) }

    // Refresh server-derived status; never cache or display provider key material.
    fun refreshReadiness() {
        val readiness = api.readiness()
        val providerReady = readiness.optJSONObject("provider")?.optBoolean("configured") == true
        val automation = readiness.optJSONObject("automation")
        val paused = automation?.optBoolean("paused") != false
        val emergencyStop = automation?.optBoolean("emergencyStop") == true
        val backend = readiness.optJSONObject("backend")
        val encryptionReady = backend?.optBoolean("encryptionKeyValid") == true
        val ready = readiness.optBoolean("readyForGeneration")
        val blockers = mutableListOf<String>()
        if (!encryptionReady) blockers.add("Backend encryption is not ready")
        if (!providerReady) blockers.add("Add and test your own Gemini/OpenAI API key")
        if (emergencyStop) blockers.add("Emergency stop is active")
        else if (paused) blockers.add("Automation is paused")
        readinessSummary = if (ready) "Ready for generation. Automation is enabled." else blockers.joinToString(" • ").ifBlank { "Readiness check incomplete." }
        val migration = readiness.optJSONObject("ownerMigration")
        ownerMigrationStatus = if (migration?.optBoolean("completed") == true) "Completed" else "Not performed (only needed to transfer your original owner data)"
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
                "Signed in. " + if (configured) "Your AI provider is configured." else "Choose Gemini or OpenAI and add your own API key."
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
                                AgentSyncScheduler.ensureScheduled(context)
                                "Signed in. " + if (configured) "Your AI provider is ready." else "Now add your Gemini or OpenAI API key."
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
                Text("Choose your AI provider", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    RadioButton(selected = provider == "gemini", onClick = { provider = "gemini" })
                    Text("Google Gemini")
                }
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    RadioButton(selected = provider == "openai", onClick = { provider = "openai" })
                    Text("OpenAI")
                }
                Text("Optional fallback provider", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    RadioButton(selected = fallbackProvider == "none", onClick = { fallbackProvider = "none" })
                    Text("None")
                }
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    RadioButton(selected = fallbackProvider == "gemini", enabled = provider != "gemini" && availableProviders.contains("gemini"), onClick = { fallbackProvider = "gemini" })
                    Text("Gemini" + if (availableProviders.contains("gemini")) " (saved)" else " (add key first)")
                }
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    RadioButton(selected = fallbackProvider == "openai", enabled = provider != "openai" && availableProviders.contains("openai"), onClick = { fallbackProvider = "openai" })
                    Text("OpenAI" + if (availableProviders.contains("openai")) " (saved)" else " (add key first)")
                }
                Button(
                    enabled = !busy && backendReady && availableProviders.contains(provider) &&
                        (fallbackProvider == "none" || (fallbackProvider != provider && availableProviders.contains(fallbackProvider))),
                    onClick = { runTask {
                        api.selectProvider(provider, fallbackProvider.takeIf { it != "none" })
                        "Primary provider: " + provider.uppercase() + "; fallback: " + fallbackProvider.uppercase() + "."
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Save provider selection") }
                OutlinedTextField(
                    value = apiKey, onValueChange = { apiKey = it },
                    modifier = Modifier.fillMaxWidth(), label = { Text("Your ${if (provider == "openai") "OpenAI" else "Gemini"} API key") },
                    singleLine = true, visualTransformation = PasswordVisualTransformation()
                )
                Button(
                    enabled = !busy && backendReady && apiKey.length >= 20,
                    onClick = {
                        val submittedKey = apiKey
                        runTask {
                            api.saveProvider(provider, submittedKey)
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
                        val result = api.testProvider(provider)
                        "Connection successful: " + result.optString("provider", provider).uppercase() + " is ready."
                    } },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("Test provider connection") }
                OutlinedButton(
                    enabled = !busy && configured,
                    onClick = { runTask {
                        api.deleteProvider(provider)
                        val saved = api.providerStatus()
                        provider = saved.optString("provider", "gemini").ifBlank { "gemini" }
                        fallbackProvider = saved.optString("fallbackProvider", "none").ifBlank { "none" }
                        val available = saved.optJSONArray("availableProviders")
                        availableProviders = if (available == null) emptyList() else (0 until available.length()).map { available.getString(it) }
                        configured = saved.optBoolean("configured")
                        apiKey = ""
                        "Selected provider key deleted. Other provider keys remain saved."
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
                    enabled = !busy && backendReady && configured && migrationToken.length >= 32,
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
        item {
            Text(
                message,
                color = if (statusColor) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
            )
            Text(
                "Security: API keys are encrypted on the server and never returned to the app. Each user's jobs and settings are accessed with that user's session only. Provider API usage may incur charges under your own Gemini/OpenAI account.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}
