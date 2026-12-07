package com.myearning.ai

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import java.util.concurrent.Executors

@Composable
fun AgentConnectionScreen(back: () -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    var endpoint by remember { mutableStateOf(store.endpoint()) }
    var token by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("No agent connection test has been run.") }
    var busy by remember { mutableStateOf(false) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  Back") }
            Text("Connect Agent Service", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("This connection will be configured only after the free-tier backend is deployed and verified.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            OutlinedTextField(endpoint, { endpoint = it }, modifier = Modifier.fillMaxWidth(), label = { Text("HTTPS Worker URL") }, placeholder = { Text("https://your-worker.workers.dev") }, singleLine = true)
            OutlinedTextField(token, { token = it }, modifier = Modifier.fillMaxWidth(), label = { Text("App access token") }, placeholder = { Text("Paste the generated token here") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
        }
        item {
            Button(enabled = !busy && endpoint.startsWith("https://") && token.length >= 32, onClick = {
                busy = true
                message = "Saving securely and checking the service…"
                executor.execute {
                    try {
                        store.save(endpoint, token)
                        val api = AgentApiClient(store)
                        val result = api.health()
                        val paused = api.automationPaused()
                        context.getSharedPreferences("myearning", android.content.Context.MODE_PRIVATE).edit().putBoolean("paused", paused).apply()
                        AgentSyncScheduler.ensureScheduled(context)
                        val text = if (result.optBoolean("configured")) "Connection verified. Server automation is ${if (paused) "paused" else "enabled"}." else "Worker responds, but backend secrets or storage are not fully configured."
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            message = text; token = ""; busy = false
                            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                            }
                        }
                    } catch (e: Exception) {
                        android.os.Handler(android.os.Looper.getMainLooper()).post { message = e.message ?: "Connection failed."; busy = false }
                    }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(if (busy) "Checking…" else "Save & test connection") }
        }
        item {
            OutlinedButton(enabled = !busy && store.isConfigured(), onClick = {
                busy = true
                executor.execute {
                    try {
                        val result = AgentApiClient(store).health()
                        val text = if (result.optBoolean("configured")) "Agent service is ready." else "Worker is online but setup is incomplete."
                        android.os.Handler(android.os.Looper.getMainLooper()).post { message = text; busy = false }
                    } catch (e: Exception) {
                        android.os.Handler(android.os.Looper.getMainLooper()).post { message = e.message ?: "Connection failed."; busy = false }
                    }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text("Test saved connection") }
            Text(message, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text("Security", fontWeight = FontWeight.Bold)
                    Text("The app access token is encrypted with Android Keystore. The Gemini API key stays only in the Worker secret store and is never entered here. Never paste passwords, OTPs or provider keys into chat.", style = MaterialTheme.typography.bodySmall)
                    Text("Use HTTPS only. Removing the connection clears the saved token.", style = MaterialTheme.typography.bodySmall)
                }
            }
            OutlinedButton(enabled = !busy && store.isConfigured(), onClick = {
                store.clear(); endpoint = ""; token = ""; message = "Saved agent connection removed."
            }, modifier = Modifier.fillMaxWidth()) { Text("Remove saved connection") }
        }
    }
}
