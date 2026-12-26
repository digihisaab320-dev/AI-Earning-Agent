package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import android.os.Handler
import android.os.Looper
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors

@Composable
fun PassphraseGateScreen(onUnlocked: () -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    val executor = remember { Executors.newSingleThreadExecutor() }

    fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    val endpoint = remember { store.endpoint().ifBlank { "https://myearning-ai-backend.digitalhisaab-app.workers.dev" } }
    var passphrase by remember { mutableStateOf("") }
    var apiKey by remember { mutableStateOf("") }
    var needsKey by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Enter your private passphrase to continue.") }
    var hasError by remember { mutableStateOf(false) }

    fun runTask(action: () -> String, onSuccess: () -> Unit = {}) {
        busy = true
        executor.execute {
            val result = try { action() to false } catch (e: Exception) {
                val detail = when (e.message) {
                    "INVALID_PASSPHRASE" -> "Passphrase galat hai. Dobara check karein."
                    "PASSPHRASE_SETUP_NOT_COMPLETED" -> "Owner ko pehle three-account setup complete karna hoga."
                    "RATE_LIMITED_TRY_LATER" -> "Bahut attempts hue. Thodi der baad try karein."
                    "CREDENTIAL_ENCRYPTION_NOT_CONFIGURED" -> "Server encryption abhi configure nahi hai."
                    "INVALID_API_KEY" -> "Gemini API key valid nahi lag rahi."
                    "PAID_PROVIDER_DISABLED_ZERO_COST" -> "Sirf Gemini free-tier supported hai."
                    else -> e.message ?: "Request failed."
                }
                ("Error: " + detail) to true
            }
            Handler(Looper.getMainLooper()).post {
                message = result.first
                hasError = result.second
                busy = false
                if (!result.second) onSuccess()
            }
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text("MyEarning AI", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Text("Your private workspace", color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(28.dp))
        if (!needsKey) {
            Text("Enter passphrase", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = passphrase, onValueChange = { passphrase = it },
                modifier = Modifier.fillMaxWidth(), label = { Text("Private passphrase") },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Password,
                    capitalization = KeyboardCapitalization.None,
                    autoCorrect = false,
                    imeAction = ImeAction.Done
                )
            )
            Spacer(Modifier.height(12.dp))
            Button(
                enabled = !busy && passphrase.length >= 24,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val submitted = passphrase
                    var keyRequired = false
                    var tradingRevoked = true
                    runTask({
                        val result = api.authenticatePassphrase(endpoint, submitted)
                        keyRequired = !result.optBoolean("providerConfigured")
                        tradingRevoked = result.optBoolean("previousTradingSessionRevoked", true)
                        AgentSyncScheduler.ensureScheduled(context)
                        val welcome = if (keyRequired) "First-time setup: add your Gemini API key once."
                            else "Welcome back. Your workspace is unlocked."
                        if (tradingRevoked) welcome
                        else welcome + " Previous account's Trading session revoke could not be confirmed; any copied token may remain valid until its 15-minute expiry."
                    }, onSuccess = {
                        passphrase = ""
                        if (!tradingRevoked) {
                            android.widget.Toast.makeText(
                                context,
                                "Previous Trading session revoke could not be confirmed. A copied token may remain valid for up to 15 minutes.",
                                android.widget.Toast.LENGTH_LONG
                            ).show()
                        }
                        if (keyRequired) needsKey = true else {
                            store.markDeviceTrusted()
                            askNotificationPermission()
                            onUnlocked()
                        }
                    })
                }
            ) { Text(if (busy) "Please wait…" else "Next") }
        } else {
            Text("Connect Google Gemini", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Text("API key ek baar save hogi. Agli baar sirf passphrase chahiye.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = apiKey, onValueChange = { apiKey = it },
                modifier = Modifier.fillMaxWidth(), label = { Text("Gemini API key") },
                singleLine = true, visualTransformation = PasswordVisualTransformation()
            )
            Spacer(Modifier.height(12.dp))
            Button(
                enabled = !busy && apiKey.trim().length >= 20,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val submitted = apiKey
                    runTask({
                        val health = api.health()
                        if (!health.optBoolean("configured")) error("CREDENTIAL_ENCRYPTION_NOT_CONFIGURED")
                        api.saveProvider("gemini", submitted)
                        api.testProvider("gemini")
                        api.selectProvider("gemini", null)
                        api.setAutomationPaused(false)
                        accountPrefs(context).edit().putBoolean("paused", false).apply()
                        store.markDeviceTrusted()
                        AgentSyncScheduler.ensureScheduled(context)
                        "Gemini key encrypted and verified. Automation enabled. Workspace unlocked."
                    }, onSuccess = {
                        apiKey = ""
                        askNotificationPermission()
                        onUnlocked()
                    })
                }
            ) { Text(if (busy) "Saving securely…" else "Save and continue") }
        }
        Spacer(Modifier.height(16.dp))
        Text(message, color = if (hasError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(24.dp))
        Text(
            "Three separate accounts • private data • Gemini only • zero-cost mode",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
