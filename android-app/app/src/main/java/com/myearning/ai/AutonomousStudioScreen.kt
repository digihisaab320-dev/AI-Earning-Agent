package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.DisposableEffect
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import android.net.Uri
import android.widget.VideoView
import android.widget.MediaController
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

@Composable
fun AutonomousStudioScreen(studio: String, back: () -> Unit, openApprovals: () -> Unit, openConnection: () -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val isLongVideoStudio = studio == "YouTube Long Video Studio"
    val studioKey = when (studio) { "Book Publishing Studio" -> "book"; "Digital Product Studio" -> "product"; else -> "shorts" }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var connected by remember { mutableStateOf(store.isConfigured()) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf(if (connected) "Loading agent jobs…" else "Connect the agent service to enable autonomous generation.") }
    var scheduleInfo by remember { mutableStateOf("Continuous automatic queue: runs 24/7, one studio after another.") }
    var jobs by remember { mutableStateOf<List<AgentJob>>(emptyList()) }
    var preparedFiles by remember { mutableStateOf<Map<String, File>>(emptyMap()) }
    var preparingIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var preparationMessages by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var youtubeConnected by remember { mutableStateOf(false) }
    var gumroadConnected by remember { mutableStateOf(false) }
    var gumroadDrafts by remember { mutableStateOf<Map<String, JSONObject>>(emptyMap()) }
    var gumroadProducts by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var gumroadOptimizations by remember { mutableStateOf<Map<String, JSONObject>>(emptyMap()) }
    var optimizingGumroadIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var appliedGumroadIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var completedGumroadIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var optimizerMessage by remember { mutableStateOf("") }
    var confirmProductOptimization by remember { mutableStateOf<Pair<String, JSONObject>?>(null) }
    var applySuggestedPrice by remember { mutableStateOf(false) }
    var applySuggestedTags by remember { mutableStateOf(true) }
    var gumroadPriceMinor by remember { mutableStateOf("") }
    var confirmGumroadDraft by remember { mutableStateOf<JSONObject?>(null) }
    var confirmPublishJob by remember { mutableStateOf<AgentJob?>(null) }
    var publishPrivacy by remember { mutableStateOf("private") }
    var youtubePublishHistory by remember { mutableStateOf<Map<String, JSONObject>>(emptyMap()) }
    var publishingJobIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var shortsDuration by remember { mutableStateOf(30) }
    val youtubeVideoMode = "shorts"
    var shortsCategory by remember { mutableStateOf("Educational facts, science, history and technology explained simply.") }
    var shortsLanguage by remember { mutableStateOf("English") }
    var shortsLanguageExpanded by remember { mutableStateOf(false) }
    var shortsPreferencesSaved by remember { mutableStateOf(false) }
    var savingShortsPreferences by remember { mutableStateOf(false) }

    fun runAsync(action: () -> Unit) {
        busy = true
        executor.execute {
            try { action() } catch (e: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post { message = e.message ?: "Agent request failed."; busy = false }
            }
        }
    }
    fun visibleStudioJobs(): List<AgentJob> = api.listJobs(studioKey).filter { job ->
        val format = job.artifact?.optJSONObject("output")?.optString("format")
        if (isLongVideoStudio) format == "youtube_long" else (studioKey != "shorts" || format != "youtube_long")
    }

    fun readYouTubePublishHistory(): Map<String, JSONObject> {
        val rows = api.publishingHistory().optJSONArray("history") ?: JSONArray()
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            if (row.optString("platform") != "youtube") return@mapNotNull null
            row.optString("sourceJobId").takeIf { it.isNotBlank() }?.let { it to row }
        }.toMap()
    }

    fun prepareDeliverables(candidates: List<AgentJob>) {
        candidates.filter { it.status == "ready_for_review" && it.artifact != null && !preparedFiles.containsKey(it.id) && it.id !in preparingIds }
            .forEach { job ->
                val artifact = job.artifact ?: return@forEach
                preparingIds = preparingIds + job.id
                preparationMessages = preparationMessages - job.id
                if (studioKey == "shorts") {
                    val output = artifact.optJSONObject("output") ?: JSONObject()
                    if (output.optString("format") == "youtube_long") {
                        // Restore the completed render and its photo-license credits after the Activity was closed.
                        val saved = LongVideoRenderService.savedResult(context, job.id)
                        val savedPath = saved?.optString("filePath").orEmpty()
                        val savedFile = File(savedPath)
                        val savedDescription = saved?.optString("description").orEmpty()
                        val savedAssets = saved?.optJSONArray("mediaAssets")
                        val sceneArray = output.optJSONArray("scenes")
                        val expectedScenes = sceneArray?.length() ?: 0
                        val narrationParts = if (sceneArray == null) emptyList() else
                            (0 until sceneArray.length()).map { sceneArray.optJSONObject(it)?.optString("voiceover").orEmpty() }
                        val narrationWords = LongVideoScriptValidator.wordCount(narrationParts)
                        val savedMediaValid = try {
                            android.media.MediaMetadataRetriever().run {
                                try {
                                    setDataSource(savedFile.absolutePath)
                                    val duration = extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                                    val hasVideo = extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                                    val hasAudio = extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                                    hasVideo && hasAudio && narrationWords in LongVideoScriptValidator.MIN_WORDS..LongVideoScriptValidator.MAX_WORDS &&
                                        duration in 300_000L..600_000L
                                } finally { release() }
                            }
                        } catch (_: Exception) { false }
                        if (saved?.optString("status") == "complete" && savedFile.isFile &&
                            savedFile.length() > 300_000L && savedMediaValid &&
                            savedDescription.contains("Visual credits (") &&
                            savedAssets != null && savedAssets.length() == expectedScenes) {
                            output.put("description", savedDescription)
                            output.put("mediaAssets", savedAssets)
                            output.put("visualsReady", true)
                            preparedFiles = preparedFiles + (job.id to savedFile)
                            preparationMessages = preparationMessages + (job.id to saved.optString("message"))
                            preparingIds = preparingIds - job.id
                            return@forEach
                        }
                        // Long-form TTS and MP4 export run in a foreground service, not the Activity.
                        LongVideoRenderService.start(context, job.id, artifact)
                    } else {
                        executor.execute {
                            artifact.put("jobId", job.id)
                            ShortVideoRenderer(context, api).render(artifact) { file, result ->
                                android.os.Handler(android.os.Looper.getMainLooper()).post {
                                    preparingIds = preparingIds - job.id
                                    preparationMessages = preparationMessages + (job.id to result)
                                    if (file != null) preparedFiles = preparedFiles + (job.id to file)
                                }
                            }
                        }
                    }
                } else {
                    executor.execute {
                        try {
                            val file = ArtifactExporter.export(context, studioKey, artifact)
                            if (studioKey == "product") {
                                api.recordProductExportVerification(job.id, file)
                            }
                            val refreshedJobs = if (studioKey == "product") visibleStudioJobs() else null
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                preparedFiles = preparedFiles + (job.id to file)
                                if (refreshedJobs != null) jobs = refreshedJobs
                                preparationMessages = preparationMessages + (job.id to "Complete export package verified: ${file.name}")
                                preparingIds = preparingIds - job.id
                            }
                        } catch (e: Exception) {
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                preparationMessages = preparationMessages + (job.id to (e.message ?: "Export preparation failed."))
                                preparingIds = preparingIds - job.id
                            }
                        }
                    }
                }
            }
    }
    fun analyzeGumroadProduct(productId: String) {
        if (productId in optimizingGumroadIds) return
        optimizingGumroadIds = optimizingGumroadIds + productId
        optimizerMessage = "Analyzing product listing with your private Gemini connection…"
        executor.execute {
            try {
                val response = api.optimizeGumroadProduct(productId)
                val optimization = response.getJSONObject("optimization")
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    gumroadOptimizations = gumroadOptimizations + (productId to optimization)
                    optimizingGumroadIds = optimizingGumroadIds - productId
                    optimizerMessage = "Optimization ready. Nothing has changed on Gumroad."
                }
            } catch (e: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    optimizingGumroadIds = optimizingGumroadIds - productId
                    optimizerMessage = e.message ?: "Product optimization failed."
                }
            }
        }
    }

    fun loadJobs() {
        if (!store.isConfigured()) { connected = false; message = "Agent service is not configured yet."; return }
        runAsync {
            val result = visibleStudioJobs()
            val publishHistory = if (studioKey == "shorts") readYouTubePublishHistory() else emptyMap()
            val shortsPrefs = if (studioKey == "shorts") api.shortsPreferences() else null
            val schedule = api.scheduleStatus()
            val connections = api.publishingConnections().optJSONArray("connections") ?: JSONArray()
            val connectedToYoutube = (0 until connections.length()).any { index ->
                val row = connections.optJSONObject(index)
                row?.optString("platform") == "youtube" && row.optString("status") == "active"
            }
            val connectedToGumroad = (0 until connections.length()).any { index ->
                val row = connections.optJSONObject(index)
                row?.optString("platform") == "gumroad" && row.optString("status") == "active"
            }
            val draftMap = if (studioKey == "product") {
                val drafts = api.gumroadDrafts().optJSONArray("drafts") ?: JSONArray()
                (0 until drafts.length()).mapNotNull { i ->
                    val draft = drafts.optJSONObject(i) ?: return@mapNotNull null
                    draft.optString("source_job_id").takeIf { it.isNotBlank() }?.let { it to draft }
                }.toMap()
            } else emptyMap()
            val optimizationStatus = if (studioKey == "product" && connectedToGumroad) {
                try { api.gumroadOptimizationStatus() } catch (_: Exception) { JSONObject() }
            } else JSONObject()
            val completedIds = optimizationStatus.optJSONArray("optimizedProductIds")?.let { array ->
                (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }.toSet()
            } ?: emptySet()
            val appliedIds = optimizationStatus.optJSONArray("appliedProductIds")?.let { array ->
                (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }.toSet()
            } ?: emptySet()
            val productCatalog = if (studioKey == "product" && connectedToGumroad) {
                try {
                    val products = api.gumroadProducts().optJSONArray("products") ?: JSONArray()
                    (0 until products.length()).mapNotNull { products.optJSONObject(it) }
                } catch (_: Exception) { emptyList() }
            } else emptyList()
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                youtubeConnected = connectedToYoutube
                gumroadConnected = connectedToGumroad
                gumroadDrafts = draftMap
                gumroadProducts = productCatalog
                completedGumroadIds = completedIds
                appliedGumroadIds = appliedIds
                jobs = result
                youtubePublishHistory = publishHistory
                shortsPrefs?.optJSONObject("preferences")?.let { prefs ->
                    shortsDuration = prefs.optInt("durationSeconds", 30).coerceIn(5, 39)
                    shortsCategory = prefs.optString("categoryDescription", "Educational facts, science, history and technology explained simply.")
                    shortsLanguage = prefs.optString("language", "English")
                    
                    shortsPreferencesSaved = shortsPrefs.optBoolean("saved", false)
                }
                scheduleInfo = schedule
                connected = true
                message = if (result.isEmpty()) "No agent output yet. Scheduled generation will appear here." else "Loaded ${result.size} recent agent result(s)."
                busy = false
            }
        }
    }
    fun saveShortsPreferences() {
        if (shortsCategory.trim().length < 5) {
            message = "Please enter a clear Shorts category or channel description."
            return
        }
        savingShortsPreferences = true
        executor.execute {
            try {
                val response = api.saveShortsPreferences(shortsDuration, shortsCategory.trim(), shortsLanguage, youtubeVideoMode, 7)
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    shortsPreferencesSaved = response.optBoolean("saved", true)
                    savingShortsPreferences = false
                    message = if (isLongVideoStudio) "Long Video preferences saved. Stories use a fixed 1,200–1,400 word target and automatic 5–10 minute audio duration." else "Shorts preferences saved. Future Shorts will follow this topic, language and duration."
                }
            } catch (e: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    savingShortsPreferences = false
                    message = e.message ?: "Could not save Shorts preferences."
                }
            }
        }
    }

    val latestJobs by rememberUpdatedState(jobs)
    DisposableEffect(context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action != LongVideoRenderService.ACTION_RESULT) return
                val id = intent.getStringExtra(LongVideoRenderService.EXTRA_JOB_ID) ?: return
                val status = intent.getStringExtra(LongVideoRenderService.EXTRA_STATUS).orEmpty()
                val result = intent.getStringExtra(LongVideoRenderService.EXTRA_MESSAGE).orEmpty()
                val path = intent.getStringExtra(LongVideoRenderService.EXTRA_FILE_PATH).orEmpty()
                val description = intent.getStringExtra(LongVideoRenderService.EXTRA_DESCRIPTION).orEmpty()
                val mediaAssetsJson = intent.getStringExtra(LongVideoRenderService.EXTRA_MEDIA_ASSETS).orEmpty()
                jobs = latestJobs.map { job ->
                    if (job.id == id) {
                        val output = job.artifact?.optJSONObject("output")
                        if (output != null) {
                            if (description.isNotBlank()) output.put("description", description)
                            if (mediaAssetsJson.isNotBlank()) {
                                try { output.put("mediaAssets", JSONArray(mediaAssetsJson)); output.put("visualsReady", true) }
                                catch (_: Exception) { output.put("visualsReady", false) }
                            }
                        }
                    }
                    job
                }
                preparingIds = preparingIds - id
                preparationMessages = preparationMessages + (id to result)
                if (status == "complete" && path.isNotBlank()) {
                    val file = File(path)
                    if (file.isFile && file.length() > 300_000L) preparedFiles = preparedFiles + (id to file)
                }
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(LongVideoRenderService.ACTION_RESULT), ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }

    LaunchedEffect(studioKey, isLongVideoStudio) { if (connected) loadJobs() }
    LaunchedEffect(studioKey, gumroadConnected, gumroadProducts) {
        if (studioKey == "product" && gumroadConnected) {
            gumroadProducts.take(5).forEach { product ->
                val id = product.optString("id")
                if (id.isNotBlank() && id !in gumroadOptimizations && id !in optimizingGumroadIds && id !in completedGumroadIds) {
                    analyzeGumroadProduct(id)
                }
            }
        }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  All studios") }
            Text(studio, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Agent-selected topics • complete draft preview • your approval before publishing", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (studioKey == "shorts") {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(if (isLongVideoStudio) "Long Video preferences" else "Shorts preferences", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text(if (isLongVideoStudio) "These settings apply only to Long Video tasks. Shorts remain independent." else "These settings apply only to Shorts tasks. Long videos use their separate Studio.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (isLongVideoStudio) {
                            Text("Automatic duration • approximately 5–10 minutes", fontWeight = FontWeight.SemiBold)
                            Text("Fixed 1,200–1,400 word story • Landscape 16:9 • exactly 18 scenes • chapters • thumbnail brief", style = MaterialTheme.typography.bodySmall)
                        } else {
                            Text("Target duration: $shortsDuration seconds", fontWeight = FontWeight.SemiBold)
                            Slider(value = shortsDuration.toFloat(), onValueChange = { shortsDuration = it.toInt().coerceIn(5, 39); shortsPreferencesSaved = false }, valueRange = 5f..39f, steps = 33)
                            Text("Vertical 9:16 • Short script • captions • quick hook", style = MaterialTheme.typography.bodySmall)
                        }
                        OutlinedTextField(value = shortsCategory, onValueChange = { shortsCategory = it.take(1000); shortsPreferencesSaved = false }, modifier = Modifier.fillMaxWidth(), label = { Text("Category / channel description") }, placeholder = { Text("Example: science facts, history mysteries, simple technology explainers…") }, minLines = 3, maxLines = 5)
                        Text("Video language", fontWeight = FontWeight.SemiBold)
                        Box {
                            OutlinedButton(onClick = { shortsLanguageExpanded = true }, modifier = Modifier.fillMaxWidth()) { Text(shortsLanguage) }
                            DropdownMenu(expanded = shortsLanguageExpanded, onDismissRequest = { shortsLanguageExpanded = false }) {
                                listOf("English", "Hindi").forEach { language ->
                                    DropdownMenuItem(text = { Text(language) }, onClick = { shortsLanguage = language; shortsLanguageExpanded = false; shortsPreferencesSaved = false })
                                }
                            }
                        }
                        Button(onClick = { saveShortsPreferences() }, enabled = connected && !savingShortsPreferences && !busy, modifier = Modifier.fillMaxWidth()) {
                            if (savingShortsPreferences) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Icon(Icons.Default.Save, null)
                            Spacer(Modifier.width(8.dp)); Text(if (savingShortsPreferences) "Saving…" else if (isLongVideoStudio) "Save Long Video Preferences" else "Save Shorts Preferences")
                        }
                        Text(if (shortsPreferencesSaved) "Saved to your private account." else "Not saved yet — press Save to apply these settings.", style = MaterialTheme.typography.bodySmall, color = if (shortsPreferencesSaved) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = if (connected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.secondaryContainer)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(if (connected) "Agent connection saved" else "Agent connection needed", fontWeight = FontWeight.Bold)
                    Text(if (connected) "The app can request and review agent jobs. Scheduled jobs run only after the Worker is deployed and Cron Triggers are enabled." else "No AI generation is running until the secure backend setup is completed.", style = MaterialTheme.typography.bodySmall)
                    Text(message, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item {
            Text(scheduleInfo, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
            Text("You only review finished work. The app does not offer manual generation.", style = MaterialTheme.typography.bodySmall)
            OutlinedButton(enabled = connected && !busy, onClick = { loadJobs() }, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Default.Refresh, null); Text(" Refresh")
            }
            if (!connected) Button(onClick = openConnection, modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Cloud, null); Text(" Connect Agent Service") }
        }
        if (studioKey == "product") {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        Text("Gumroad Product Optimizer", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text("Your connected seller account's existing listings are checked privately. The agent prepares improved titles, descriptions, buyer previews, tags and free promotional content. No listing is changed automatically.", style = MaterialTheme.typography.bodySmall)
                        if (!gumroadConnected) {
                            Text("Connect your Gumroad seller account to inspect existing products.", style = MaterialTheme.typography.bodySmall)
                            OutlinedButton(onClick = openConnection, modifier = Modifier.fillMaxWidth()) { Text("Connect Gumroad") }
                        } else if (gumroadProducts.isEmpty()) {
                            Text("No existing Gumroad products were returned. Refresh after confirming your seller connection.", style = MaterialTheme.typography.bodySmall)
                        }
                        optimizerMessage.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                        gumroadProducts.forEach { product ->
                            Divider()
                            Text(product.optString("name"), fontWeight = FontWeight.SemiBold)
                            Text("Price: " + product.optString("currency") + " " + (product.optInt("price") / 100.0), style = MaterialTheme.typography.bodySmall)
                            if (product.optString("short_url").isNotBlank()) Text(product.optString("short_url"), style = MaterialTheme.typography.bodySmall)
                            val productId = product.optString("id")
                            val optimization = gumroadOptimizations[productId]
                            if (optimization == null && productId in completedGumroadIds) {
                                Text(
                                    if (productId in appliedGumroadIds) "Listing already optimized and saved. No repeat optimization needed."
                                    else "Optimization already completed. Use Re-analyze only when you want a fresh review.",
                                    color = MaterialTheme.colorScheme.primary,
                                    style = MaterialTheme.typography.bodySmall
                                )
                                if (productId !in appliedGumroadIds) {
                                    OutlinedButton(
                                        enabled = !busy && productId !in optimizingGumroadIds,
                                        onClick = { completedGumroadIds = completedGumroadIds - productId; analyzeGumroadProduct(productId) },
                                        modifier = Modifier.fillMaxWidth()
                                    ) { Text("Re-analyze listing") }
                                }
                            } else if (optimization == null) {
                                OutlinedButton(
                                    enabled = productId !in optimizingGumroadIds && !busy,
                                    onClick = { analyzeGumroadProduct(productId) },
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    if (productId in optimizingGumroadIds) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                                    Spacer(Modifier.width(8.dp)); Text("Analyze & improve this listing")
                                }
                            } else {
                                Text("Suggested title", fontWeight = FontWeight.SemiBold)
                                Text(optimization.optString("title"), style = MaterialTheme.typography.bodySmall)
                                Text("Suggested description", fontWeight = FontWeight.SemiBold)
                                Text(optimization.optString("description"), style = MaterialTheme.typography.bodySmall)
                                val tags = optimization.optJSONArray("tags") ?: JSONArray()
                                Text("Suggested tags: " + (0 until tags.length()).joinToString(", ") { tags.optString(it) }, style = MaterialTheme.typography.bodySmall)
                                val preview = optimization.optJSONObject("buyerPreview") ?: JSONObject()
                                Text("Buyer preview: " + preview.optString("whoItsFor") + "\nIncluded: " + preview.optString("whatIsIncluded") + "\nHow to use: " + preview.optString("howToUse"), style = MaterialTheme.typography.bodySmall)
                                val fileAudit = optimization.optJSONObject("fileAudit")
                                Text("Downloadable file audit: " + (fileAudit?.optString("status") ?: "not_inspected") + ". " + (fileAudit?.optString("reason") ?: "The product ZIP was not downloaded or inspected."), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                                val changes = optimization.optJSONArray("changes") ?: JSONArray()
                                if (changes.length() > 0) {
                                    Text("What improves", fontWeight = FontWeight.SemiBold)
                                    for (i in 0 until changes.length()) Text("• " + changes.optString(i), style = MaterialTheme.typography.bodySmall)
                                }
                                val priceRationale = optimization.optString("priceRationale")
                                if (priceRationale.isNotBlank()) Text("Price suggestion: " + (if (optimization.isNull("suggestedPriceMinor")) "No reliable change suggested" else (optimization.optLong("suggestedPriceMinor") / 100.0).toString()) + " • " + priceRationale, style = MaterialTheme.typography.bodySmall)
                                val kit = optimization.optJSONObject("marketingKit") ?: JSONObject()
                                val pins = kit.optJSONArray("pinterest") ?: JSONArray()
                                Text("Free marketing kit", fontWeight = FontWeight.SemiBold)
                                for (i in 0 until pins.length()) {
                                    val pin = pins.optJSONObject(i) ?: continue
                                    Text("Pinterest: " + pin.optString("title"), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
                                    Text(pin.optString("description"), style = MaterialTheme.typography.bodySmall)
                                }
                                val instagram = kit.optJSONArray("instagram") ?: JSONArray()
                                for (i in 0 until instagram.length()) Text("Instagram: " + instagram.optString(i), style = MaterialTheme.typography.bodySmall)
                                if (kit.optString("linkedin").isNotBlank()) Text("LinkedIn: " + kit.optString("linkedin"), style = MaterialTheme.typography.bodySmall)
                                if (productId in appliedGumroadIds) {
                                    Text("Listing update applied with your approval.", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                                } else {
                                    Button(onClick = { applySuggestedPrice = false; applySuggestedTags = true; confirmProductOptimization = productId to optimization }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                                        Text("Review & approve listing update")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if (jobs.isEmpty()) {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.AutoAwesome, null, tint = MaterialTheme.colorScheme.primary)
                        Text("No completed drafts yet", fontWeight = FontWeight.Bold)
                        Text("Once connected, the agent selects a topic and creates the draft without asking you to write the idea, title or description.", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        } else {
            items(jobs.size) { index ->
                val job = jobs[index]
                Card {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        Text(job.title.ifBlank { "Agent job" }, fontWeight = FontWeight.Bold)
                        val gumroadPublished = studioKey == "product" && gumroadDrafts[job.id]?.optString("status") == "published"
                        val displayStatus = if (gumroadPublished) "published" else job.status
                        Text("Status: ${displayStatus.replace('_', ' ')}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                        Text(job.summary, style = MaterialTheme.typography.bodySmall)
                        if (job.errorCode.isNotBlank()) Text(friendlyAgentError(job.errorCode), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        job.artifact?.let { artifact ->
                            if (studioKey == "product" && job.reviewDecision == "approved") {
                                Text("Approved product is retained here. MyEarning AI prepares and verifies its ZIP first; then create an unpublished Gumroad draft, followed by a separate Publish Now confirmation.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                            }
                            ArtifactPreview(studioKey, artifact)
                            ResearchEvidence(artifact)
                            val prepared = preparedFiles[job.id]
                            if (prepared != null) {
                                Text("Complete deliverable ready: ${prepared.name}", fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
                                if (studioKey == "shorts") {
                                    preparationMessages[job.id]?.takeIf { it.isNotBlank() }?.let {
                                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Text("Please listen to the full preview before approval. Narration is generated by Gemini. Listen to the complete preview before approval.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                                    val isLongVideoFile = job.artifact?.optJSONObject("output")?.optString("format") == "youtube_long"
                                    ShortVideoPreview(prepared, landscape = isLongVideoFile)
                                    if (isLongVideoFile) LongVideoFileDetails(prepared)
                                }
                                OutlinedButton(onClick = {
                                    try { ArtifactExporter.share(context, prepared, if (studioKey == "shorts") "video/mp4" else "application/zip") }
                                    catch (e: Exception) { preparationMessages = preparationMessages + (job.id to (e.message ?: "Could not share file.")) }
                                }, modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Share, null); Spacer(Modifier.width(8.dp)); Text("Share finished file") }
                            } else if (job.id in preparingIds) {
                                LinearProgressIndicator(Modifier.fillMaxWidth())
                                Text(if (studioKey == "shorts") { if (isLongVideoStudio) "Creating your 5–10 minute narrated 16:9 video on this device…" else "Creating your saved-duration narrated Short automatically…" } else "Packaging the complete files automatically…", style = MaterialTheme.typography.bodySmall)
                            } else {
                                Text(preparationMessages[job.id] ?: "The final file is prepared on this device when you request a preview.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                OutlinedButton(onClick = { prepareDeliverables(listOf(job)) }, modifier = Modifier.fillMaxWidth()) {
                                    Text(if (studioKey == "shorts") "Prepare video preview" else "Prepare final files")
                                }
                            }
                        }
                        val qa = job.artifact?.optJSONArray("qualityChecks") ?: JSONArray()
                        if (qa.length() > 0) {
                            Text("Quality checks", fontWeight = FontWeight.SemiBold)
                            for (q in 0 until qa.length()) {
                                val check = qa.optJSONObject(q) ?: continue
                                val exportVerifiedOnDevice = check.optString("check") == "final_deliverable_export" && preparedFiles.containsKey(job.id)
                                val passed = check.optBoolean("passed") || exportVerifiedOnDevice
                                val detail = if (exportVerifiedOnDevice) "Verified on this Android device: ${preparedFiles[job.id]?.name}" else check.optString("detail")
                                Text((if (passed) "✓ " else "⚠ ") + check.optString("check") + ": " + detail, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        val storyOutput = job.artifact?.optJSONObject("output")
                        val storyQuality = storyOutput?.optJSONObject("storyQuality")
                        if (studioKey == "shorts" && storyQuality != null && storyQuality.optBoolean("applicable")) {
                            Text("Story quality review", fontWeight = FontWeight.SemiBold)
                            Text("Story type: " + storyQuality.optString("storyType", storyOutput.optString("storyType", "not declared")) +
                                " • " + (if (storyQuality.optBoolean("passed")) "Automated checks passed" else "Automated checks failed"),
                                style = MaterialTheme.typography.bodySmall)
                            val editorialLabel = storyOutput.optString("editorialLabel")
                            if (editorialLabel.isNotBlank()) Text("Viewer-facing label: $editorialLabel", style = MaterialTheme.typography.bodySmall)
                            val storyChecks = storyQuality.optJSONArray("checks") ?: JSONArray()
                            for (index in 0 until storyChecks.length()) {
                                val check = storyChecks.optJSONObject(index) ?: continue
                                Text((if (check.optBoolean("passed")) "✓ " else "⚠ ") +
                                    check.optString("id") + ": " + check.optString("detail"),
                                    style = MaterialTheme.typography.bodySmall)
                            }
                            val limitations = storyOutput.optJSONArray("limitations") ?: JSONArray()
                            for (index in 0 until limitations.length()) {
                                val note = limitations.optString(index)
                                if (note.isNotBlank()) Text("Disclosure: $note", style = MaterialTheme.typography.bodySmall)
                            }
                            if (storyQuality.optString("storyType") == "factual") {
                                Text("Human fact-check required: automated source matching is not proof that the incident or every claim is true. Review the sources before approval or publishing.",
                                    color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            } else {
                                Text("Check the visible fictional/inspired label and story meaning before approval.",
                                    style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        if (studioKey == "product" && job.status == "ready_for_review" && job.reviewDecision == "approved" && preparedFiles[job.id] != null) {
                            val existingDraft = gumroadDrafts[job.id]
                            if (!gumroadConnected) {
                                Text("Draft approved. Connect your own Gumroad seller account before creating a store draft.", style = MaterialTheme.typography.bodySmall)
                                OutlinedButton(onClick = openConnection, modifier = Modifier.fillMaxWidth()) { Text("Connect Gumroad") }
                            } else if (existingDraft == null) {
                                OutlinedTextField(
                                    value = gumroadPriceMinor,
                                    onValueChange = { gumroadPriceMinor = it.filter(Char::isDigit).take(9) },
                                    modifier = Modifier.fillMaxWidth(),
                                    label = { Text("Product price in minor units (e.g. 999 = 9.99)") },
                                    singleLine = true
                                )
                                Text("Gumroad uses the seller account's configured currency. This creates an unpublished draft only.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Button(enabled = !busy && gumroadPriceMinor.toLongOrNull()?.let { it > 0 } == true, onClick = {
                                    val price = gumroadPriceMinor.toLongOrNull() ?: return@Button
                                    runAsync {
                                        val output = job.artifact?.optJSONObject("output") ?: JSONObject()
                                        val listing = output.optString("listingDescription").ifBlank { job.summary }
                                        val result = api.createGumroadDraft(job.id, preparedFiles[job.id]!!, job.title, listing, price)
                                        val draft = JSONObject()
                                            .put("id", result.optString("draftId"))
                                            .put("source_job_id", job.id)
                                            .put("external_product_id", result.optString("productId"))
                                            .put("external_url", result.optString("productUrl"))
                                            .put("product_name", job.title)
                                            .put("price_minor", price)
                                            .put("status", result.optString("status", "draft"))
                                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                                            gumroadDrafts = gumroadDrafts + (job.id to draft)
                                            message = "Unpublished Gumroad draft created. Public sale is still disabled."
                                            busy = false
                                        }
                                    }
                                }, modifier = Modifier.fillMaxWidth()) { Text("Create unpublished Gumroad draft") }
                            } else {
                                val draftStatus = existingDraft.optString("status")
                                Text("Gumroad draft: $draftStatus", fontWeight = FontWeight.SemiBold)
                                val productUrl = existingDraft.optString("external_url")
                                if (productUrl.isNotBlank()) Text(productUrl, style = MaterialTheme.typography.bodySmall)
                                if (draftStatus == "draft") {
                                    Button(enabled = !busy, onClick = { confirmGumroadDraft = existingDraft }, modifier = Modifier.fillMaxWidth()) {
                                        Icon(Icons.Default.Publish, null); Text(" Publish Now on Gumroad")
                                    }
                                } else if (draftStatus == "published") {
                                    Text("This product is live on Gumroad.", color = MaterialTheme.colorScheme.primary)
                                }
                            }
                        }
                        if (studioKey == "shorts" && job.status == "ready_for_review" && job.reviewDecision == "approved") {
                            val publishRecord = youtubePublishHistory[job.id]
                            val publishStatus = publishRecord?.optString("status").orEmpty()
                            val publishedUrl = publishRecord?.optString("externalUrl").orEmpty()
                            val publishError = publishRecord?.optString("errorCode").orEmpty()
                            when {
                                publishStatus == "published" -> {
                                    Text("Published successfully to YouTube", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                                    if (publishedUrl.isNotBlank()) Text(publishedUrl, style = MaterialTheme.typography.bodySmall)
                                }
                                publishStatus == "uploading" || job.id in publishingJobIds -> {
                                    LinearProgressIndicator(Modifier.fillMaxWidth())
                                    Text("YouTube upload is in progress. If the app or network was interrupted, resume from the last server-confirmed byte.", style = MaterialTheme.typography.bodySmall)
                                    OutlinedButton(enabled = !busy, onClick = { loadJobs() }, modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Refresh, null); Text(" Refresh upload status") }
                                    if (youtubeConnected && preparedFiles[job.id] != null) {
                                        Button(enabled = !busy, onClick = { publishPrivacy = "private"; confirmPublishJob = job }, modifier = Modifier.fillMaxWidth()) {
                                            Icon(Icons.Default.Publish, null); Text(" Resume YouTube upload")
                                        }
                                    }
                                }
                                !youtubeConnected -> {
                                Text("Draft approved. Connect your own YouTube channel before publishing.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                OutlinedButton(onClick = openConnection, modifier = Modifier.fillMaxWidth()) {
                                    Icon(Icons.Default.Cloud, null); Text(" Connect YouTube")
                                }
                                }
                                preparedFiles[job.id] != null -> {
                                    if (publishStatus == "failed") {
                                        Text("Last upload failed: " + publishError.ifBlank { "UNKNOWN_PUBLISH_ERROR" }, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                                    }
                                    Button(enabled = !busy && job.id !in publishingJobIds, onClick = { publishPrivacy = "private"; confirmPublishJob = job }, modifier = Modifier.fillMaxWidth()) {
                                        Icon(Icons.Default.Publish, null); Text(if (publishStatus == "failed") " Retry YouTube upload" else " Publish to my YouTube channel")
                                    }
                                }
                            }
                        }
                        if (job.status == "ready_for_review" && job.reviewDecision.isBlank()) {
                            Text("Content approval does not authorize public upload, pricing or account changes.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(enabled = !busy && preparedFiles.containsKey(job.id), onClick = {
                                    runAsync {
                                        api.review(job.id, true)
                                        val updated = visibleStudioJobs()
                                        android.os.Handler(android.os.Looper.getMainLooper()).post { jobs = updated; message = "Content review recorded. Publishing is still not authorized."; busy = false }
                                    }
                                }, modifier = Modifier.weight(1f)) { Text("Approve draft") }
                                OutlinedButton(enabled = !busy, onClick = {
                                    runAsync {
                                        api.review(job.id, false)
                                        val updated = visibleStudioJobs()
                                        android.os.Handler(android.os.Looper.getMainLooper()).post { jobs = updated; message = "Draft rejected."; busy = false }
                                    }
                                }, modifier = Modifier.weight(1f)) { Text("Reject") }
                            }
                        }
                    }
                }
            }
        }
        item { Text("YouTube and Gumroad require content approval plus a separate Publish Now confirmation. YouTube uploads default to Private. Gumroad draft creation never makes a product public; KDP and Google Play Books remain ready-to-upload hand-off.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        item { TextButton(onClick = openApprovals) { Text("Open Approval Center") } }
    }
    val pendingProductOptimization = confirmProductOptimization
    if (pendingProductOptimization != null) {
        val productId = pendingProductOptimization.first
        val optimization = pendingProductOptimization.second
        val suggestedPrice = if (optimization.isNull("suggestedPriceMinor")) null else optimization.optLong("suggestedPriceMinor")
        AlertDialog(
            onDismissRequest = { if (!busy) confirmProductOptimization = null },
            title = { Text("Approve Gumroad listing changes?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("The title, description and short buyer summary will be updated after confirmation. Tags are optional and replace the entire current tag list if selected. Promotional posts remain recommendations.")
                    Text("New title: " + optimization.optString("title"), fontWeight = FontWeight.SemiBold)
                    Text("New description: " + optimization.optString("description"), style = MaterialTheme.typography.bodySmall)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = applySuggestedTags, onCheckedChange = { applySuggestedTags = it })
                        Text("Replace current tags with the suggested tags", style = MaterialTheme.typography.bodySmall)
                    }
                    if (suggestedPrice != null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = applySuggestedPrice, onCheckedChange = { applySuggestedPrice = it })
                            Text("Also update price to " + (suggestedPrice / 100.0), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    Text("The downloadable file and cover image will NOT be changed by this action. File-level quality review is still required.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = {
                Button(enabled = !busy, onClick = {
                    confirmProductOptimization = null
                    runAsync {
                        val response = api.applyGumroadProductOptimization(productId, optimization, applySuggestedPrice, applySuggestedTags)
                        val refreshed = api.gumroadProducts().optJSONArray("products") ?: JSONArray()
                        val products = (0 until refreshed.length()).mapNotNull { refreshed.optJSONObject(it) }
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            gumroadProducts = products
                            appliedGumroadIds = appliedGumroadIds + productId
                            completedGumroadIds = completedGumroadIds + productId
                            optimizerMessage = "Approved listing title, description, summary and selected tags applied. " + response.optString("productId")
                            busy = false
                        }
                    }
                }) { Text("Confirm & apply changes") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { confirmProductOptimization = null }) { Text("Cancel") }
            }
        )
    }
    val selectedGumroadDraft = confirmGumroadDraft
    if (selectedGumroadDraft != null) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirmGumroadDraft = null },
            title = { Text("Publish Gumroad product?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("This will enable the already-created Gumroad draft for public sale. The product file, title, description and price have been uploaded to Gumroad.")
                    Text("Product: " + selectedGumroadDraft.optString("product_name"), fontWeight = FontWeight.SemiBold)
                    Text("Price: " + selectedGumroadDraft.optLong("price_minor") + " minor units in the seller account currency.")
                    Text("Only continue if the price, rights and product files are correct.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = {
                Button(enabled = !busy, onClick = {
                    val draftId = selectedGumroadDraft.optString("id")
                    confirmGumroadDraft = null
                    runAsync {
                        val result = api.publishGumroadDraft(draftId)
                        val updated = JSONObject(selectedGumroadDraft.toString()).put("status", "published")
                        val refreshedJobs = visibleStudioJobs()
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            jobs = refreshedJobs
                            gumroadDrafts = gumroadDrafts + (updated.optString("source_job_id") to updated)
                            message = if (result.optString("productUrl").isNotBlank()) "Gumroad product published: " + result.optString("productUrl") else "Gumroad product published."
                            busy = false
                        }
                    }
                }) { Text("Publish Now") }
            },
            dismissButton = { TextButton(enabled = !busy, onClick = { confirmGumroadDraft = null }) { Text("Cancel") } }
        )
    }
    val selectedPublishJob = confirmPublishJob
    if (selectedPublishJob != null) {
        AlertDialog(
            onDismissRequest = { if (!busy) confirmPublishJob = null },
            title = { Text("Confirm YouTube upload") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("This is a separate publishing authorization. The approved video (Short or 5–10 minute long-form) will be uploaded to the YouTube channel connected to this MyEarning AI account.")
                    Text("Visibility", fontWeight = FontWeight.SemiBold)
                    listOf("private" to "Private (recommended)", "unlisted" to "Unlisted", "public" to "Public").forEach { (value, label) ->
                        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            RadioButton(selected = publishPrivacy == value, onClick = { publishPrivacy = value })
                            Text(label)
                        }
                    }
                    Text("The upload cannot be treated as private once you choose Public.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
            },
            confirmButton = {
                Button(enabled = !busy && preparedFiles[selectedPublishJob.id] != null, onClick = {
                    val file = preparedFiles[selectedPublishJob.id] ?: return@Button
                    val privacy = publishPrivacy
                    confirmPublishJob = null
                    runAsync {
                        val output = selectedPublishJob.artifact?.optJSONObject("output") ?: JSONObject()
                        val baseDescription = output.optString("description").ifBlank { output.optString("summary") }
                        val hashtags = output.optJSONArray("hashtags") ?: JSONArray()
                        val hashtagLine = (0 until hashtags.length()).joinToString(" ") { hashtags.optString(it) }.trim()
                        val description = if (hashtagLine.isBlank()) baseDescription else baseDescription + "\n\n" + hashtagLine
                        val rawTags = output.optJSONArray("tags") ?: JSONArray()
                        val tagSet = linkedSetOf<String>()
                        for (i in 0 until rawTags.length()) rawTags.optString(i).trim().removePrefix("#").takeIf { it.isNotBlank() }?.let(tagSet::add)
                        for (i in 0 until hashtags.length()) hashtags.optString(i).trim().removePrefix("#").takeIf { it.isNotBlank() }?.let(tagSet::add)
                        listOf(output.optString("topic"), output.optString("summary"), selectedPublishJob.title).forEach { source ->
                            source.split(Regex("[^\\p{L}\\p{N}]+")).filter { it.length >= 3 }.take(8).forEach { tagSet.add(it) }
                        }
                        val youtubeTags = tagSet.take(30).toList()
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            publishingJobIds = publishingJobIds + selectedPublishJob.id
                            youtubePublishHistory = youtubePublishHistory + (selectedPublishJob.id to JSONObject().put("status", "uploading"))
                            message = "Uploading video to YouTube…"
                        }
                        try {
                            val existingHistory = readYouTubePublishHistory()[selectedPublishJob.id]
                            if (existingHistory?.optString("status") == "published") {
                                val refreshedJobs = visibleStudioJobs()
                                android.os.Handler(android.os.Looper.getMainLooper()).post {
                                    jobs = refreshedJobs
                                    youtubePublishHistory = youtubePublishHistory + (selectedPublishJob.id to existingHistory)
                                    message = "This video is already published: " + existingHistory.optString("externalUrl")
                                    publishingJobIds = publishingJobIds - selectedPublishJob.id
                                    busy = false
                                }
                                return@runAsync
                            }
                            val result = api.uploadYouTubeVideo(selectedPublishJob.id, file, selectedPublishJob.title, description, youtubeTags, privacy)
                            val history = readYouTubePublishHistory()
                            val refreshedJobs = visibleStudioJobs()
                            val record = history[selectedPublishJob.id]
                            val url = result.optString("videoUrl").ifBlank { result.optString("videoUrl") }
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                jobs = refreshedJobs
                                youtubePublishHistory = history
                                message = if (url.isNotBlank()) "Published successfully: $url" else if (record?.optString("status") == "published") "Published successfully: " + record.optString("externalUrl") else "YouTube upload response received. Refresh to verify status."
                                publishingJobIds = publishingJobIds - selectedPublishJob.id
                                busy = false
                            }
                        } catch (error: Exception) {
                            val history = try { readYouTubePublishHistory() } catch (_: Exception) { emptyMap() }
                            val refreshedJobs = try { visibleStudioJobs() } catch (_: Exception) { jobs }
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                jobs = refreshedJobs
                                if (history.isNotEmpty()) youtubePublishHistory = history
                                val record = history[selectedPublishJob.id]
                                message = when (record?.optString("status")) {
                                    "published" -> "YouTube confirms this video is published: " + record.optString("externalUrl")
                                    "uploading", "queued" -> "YouTube upload is still processing. Refresh status before trying again."
                                    "failed" -> "YouTube upload failed: " + record.optString("errorCode").ifBlank { error.message ?: "UNKNOWN_PUBLISH_ERROR" }
                                    else -> "YouTube upload result could not be confirmed: " + (error.message ?: "UNKNOWN_PUBLISH_ERROR")
                                }
                                publishingJobIds = publishingJobIds - selectedPublishJob.id
                                busy = false
                            }
                        }
                    }
                }) { Text("Publish Now") }
            },
            dismissButton = {
                TextButton(enabled = !busy, onClick = { confirmPublishJob = null }) { Text("Cancel") }
            }
        )
    }
}



private fun friendlyAgentError(code: String): String = when {
    code.contains("INSUFFICIENT_REGIONAL_TREND_EVIDENCE") -> "Not enough reliable regional trend data today. The agent stopped instead of guessing."
    code.contains("INSUFFICIENT_BOOK_CATALOG_EVIDENCE") -> "Not enough book-catalog evidence this month. No book was created."
    code.contains("INSUFFICIENT_REGIONAL_TREND_EVIDENCE") -> "Not enough regional research this month. No book or product was created."
    code.contains("TREND_SOURCE_UNAVAILABLE") -> "Trend feeds are unavailable. The agent stopped instead of inventing a trending topic."
    code.contains("PROVIDER_QUOTA_EXCEEDED") -> "The free AI quota is temporarily unavailable. No paid fallback was used."
    code.contains("AI_PROVIDER_NOT_CONFIGURED") -> "The secure AI provider is not configured yet."
    code.contains("ARTIFACT_EXCEEDS_SAFE_D1_ROW_LIMIT") -> "The generated files exceeded the safe free database size limit."
    else -> "Agent run stopped safely: $code"
}

@Composable
private fun ResearchEvidence(artifact: JSONObject) {
    val research = artifact.optJSONArray("research") ?: return
    Text("Research evidence", fontWeight = FontWeight.SemiBold)
    for (i in 0 until research.length()) {
        val source = research.optJSONObject(i) ?: continue
        Text(source.optString("kind").replace('_', ' '), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        Text("Retrieved: " + source.optString("retrievedAt"), style = MaterialTheme.typography.bodySmall)
        val topics = source.optJSONArray("topics")
        if (topics != null) {
            Text((0 until topics.length()).joinToString(" • ") { topics.optString(it) }, style = MaterialTheme.typography.bodySmall)
        }
        if (source.optString("query").isNotBlank()) {
            Text("Channel brief: " + source.optString("query"), style = MaterialTheme.typography.bodySmall)
        }
        if (source.optString("status").isNotBlank()) {
            Text("Research status: " + source.optString("status").replace('_', ' '), style = MaterialTheme.typography.bodySmall)
        }
        if (source.optString("kind") == "digital_product_market_research") {
            Text("Public-signal coverage: " + source.optInt("evidenceCoverageScore") + "/100 • " + source.optString("confidence").replace('_', ' '), fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
            Text(source.optString("scoreMeaning"), style = MaterialTheme.typography.bodySmall)
            val searchIntent = source.optJSONObject("searchIntent")
            val suggestions = searchIntent?.optJSONArray("suggestions") ?: JSONArray()
            if (suggestions.length() > 0) {
                Text("Search suggestions (not volume)", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
                Text((0 until suggestions.length()).joinToString(" • ") { suggestions.optString(it) }, style = MaterialTheme.typography.bodySmall)
            }
            listOf("marketplaceDiscovery" to "Marketplace discovery", "customerDiscussions" to "Customer discussions").forEach { (key, label) ->
                val group = source.optJSONObject(key) ?: return@forEach
                val items = group.optJSONArray("results") ?: JSONArray()
                Text("$label: ${items.length()} public results", fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
                for (index in 0 until minOf(items.length(), 5)) {
                    val item = items.optJSONObject(index) ?: continue
                    Text(item.optString("title"), style = MaterialTheme.typography.bodySmall)
                    if (item.optString("url").isNotBlank()) Text(item.optString("url"), style = MaterialTheme.typography.labelSmall)
                }
                if (items.length() == 0 && group.optString("status") == "source_unavailable") {
                    Text("Source unavailable: " + group.optString("error"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
            }
            val limitations = source.optJSONArray("researchLimitations") ?: JSONArray()
            for (index in 0 until limitations.length()) Text("• " + limitations.optString(index), style = MaterialTheme.typography.bodySmall)
        }
        val results = source.optJSONArray("results")
        if (results != null) {
            for (j in 0 until results.length()) {
                val item = results.optJSONObject(j) ?: continue
                val date = item.optString("publishedAt").ifBlank { item.optString("publishedDate") }
                val rating = if (source.optString("kind") == "google_books_catalog") " • ratings: " + item.optInt("ratingsCount") else ""
                Text(item.optString("title") + rating + if (date.isNotBlank()) " • " + date else "", style = MaterialTheme.typography.bodySmall)
                if (item.optString("url").isNotBlank()) Text(item.optString("url"), style = MaterialTheme.typography.labelSmall)
            }
        }
        Text(source.optString("source"), style = MaterialTheme.typography.labelSmall)
    }
    Text("Research signals are not verified sales data or proof of purchase demand.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}


@Composable
fun ShortVideoPreview(file: File, autoPlay: Boolean = true, landscape: Boolean = false, allowFullscreen: Boolean = true) {
    var fullscreen by remember(file.absolutePath) { mutableStateOf(false) }
    var inlineVideo by remember(file.absolutePath) { mutableStateOf<VideoView?>(null) }
    var fullscreenVideo by remember(file.absolutePath) { mutableStateOf<VideoView?>(null) }
    var playbackPosition by remember(file.absolutePath) { mutableStateOf(0) }
    var wasPlaying by remember(file.absolutePath) { mutableStateOf(autoPlay) }

    fun closeFullscreen() {
        playbackPosition = fullscreenVideo?.currentPosition ?: playbackPosition
        fullscreenVideo?.pause()
        fullscreen = false
        inlineVideo?.seekTo(playbackPosition)
        if (wasPlaying) inlineVideo?.start()
    }

    Box(Modifier.fillMaxWidth()) {
        AndroidView(
            factory = { ctx ->
                VideoView(ctx).also { view ->
                    inlineVideo = view
                    val controller = MediaController(ctx)
                    controller.setAnchorView(view)
                    view.setMediaController(controller)
                    view.setVideoURI(Uri.fromFile(file))
                    view.setOnPreparedListener { player -> player.isLooping = false; if (autoPlay) view.start() }
                }
            },
            modifier = Modifier.fillMaxWidth().height(if (landscape) 230.dp else 420.dp)
        )
        if (allowFullscreen) {
            IconButton(
                onClick = {
                    playbackPosition = inlineVideo?.currentPosition ?: 0
                    wasPlaying = inlineVideo?.isPlaying == true
                    inlineVideo?.pause()
                    fullscreen = true
                },
                modifier = Modifier.align(Alignment.TopEnd)
            ) { Icon(Icons.Default.Fullscreen, contentDescription = "Open video fullscreen", tint = Color.White) }
        }
    }

    if (fullscreen) {
        Dialog(
            onDismissRequest = { closeFullscreen() },
            properties = DialogProperties(usePlatformDefaultWidth = false)
        ) {
            Box(Modifier.fillMaxSize().background(Color.Black)) {
                AndroidView(
                    factory = { ctx ->
                        VideoView(ctx).also { view ->
                            fullscreenVideo = view
                            val controller = MediaController(ctx)
                            controller.setAnchorView(view)
                            view.setMediaController(controller)
                            view.setVideoURI(Uri.fromFile(file))
                            view.setOnPreparedListener { player ->
                                player.isLooping = false
                                view.seekTo(playbackPosition)
                                if (wasPlaying) view.start()
                            }
                        }
                    },
                    modifier = Modifier.fillMaxSize()
                )
                IconButton(onClick = { closeFullscreen() }, modifier = Modifier.align(Alignment.TopEnd)) {
                    Icon(Icons.Default.Close, contentDescription = "Close fullscreen video", tint = Color.White)
                }
            }
        }
    }
}

@Composable
fun ArtifactPreview(studio: String, artifact: JSONObject) {
    val output = artifact.optJSONObject("output") ?: return
    Text("Generated preview", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
    if (output.optBoolean("mediaRightsReviewRequired", false)) {
        Text(
            "RIGHTS REVIEW REQUIRED: " + output.optString("mediaRightsReviewMessage"),
            color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.SemiBold
        )
    }
    when (studio) {
        "shorts" -> {
            val longForm = output.optString("format") == "youtube_long"
            Text("Topic: " + output.optString("topic"), fontWeight = FontWeight.SemiBold)
            if (longForm) {
                Text("Long-form • 16:9 landscape • " + ((output.optJSONArray("scenes")?.let { scenes -> (0 until scenes.length()).sumOf { scenes.optJSONObject(it)?.optInt("seconds") ?: 0 } } ?: 0) / 60) + " minutes", style = MaterialTheme.typography.bodySmall)
                Text("Thumbnail concept: " + output.optString("thumbnailBrief"), style = MaterialTheme.typography.bodySmall)
                Text("Full narration script", fontWeight = FontWeight.SemiBold)
                Text(output.optString("script"))
                val chapters = output.optJSONArray("chapters") ?: JSONArray()
                for (i in 0 until chapters.length()) {
                    val chapter = chapters.optJSONObject(i) ?: continue
                    Text("Chapter: " + chapter.optString("title") + " • " + chapter.optInt("startSeconds") + " sec", fontWeight = FontWeight.SemiBold)
                }
            } else {
                Text("Language: " + output.optString("language", "English") + " • Target duration: " + output.optInt("targetDurationSeconds", 0) + " sec", style = MaterialTheme.typography.bodySmall)
                Text("Hook: " + output.optString("hook"))
                Text(output.optString("script"))
            }
            Text("Description: " + output.optString("description"), style = MaterialTheme.typography.bodySmall)
            val scenes = output.optJSONArray("scenes") ?: JSONArray()
            for (i in 0 until scenes.length()) {
                val scene = scenes.optJSONObject(i) ?: continue
                Text("Scene " + (i + 1) + " • " + scene.optString("seconds") + " sec", fontWeight = FontWeight.SemiBold)
                Text(scene.optString("visualBrief") + " | Caption: " + scene.optString("caption"), style = MaterialTheme.typography.bodySmall)
                if (longForm) Text("Narration: " + scene.optString("voiceover"), style = MaterialTheme.typography.bodySmall)
            }
        }
        "book" -> {
            Text(output.optString("subtitle"), color = MaterialTheme.colorScheme.primary)
            Text("Audience: " + output.optString("audience"), style = MaterialTheme.typography.bodySmall)
            val chapters = output.optJSONArray("chapters") ?: JSONArray()
            for (i in 0 until chapters.length()) {
                val chapter = chapters.optJSONObject(i) ?: continue
                Text("Chapter ${i + 1}: " + chapter.optString("title"), fontWeight = FontWeight.SemiBold)
                Text(chapter.optString("body"), style = MaterialTheme.typography.bodySmall)
            }
            val notes = output.optJSONArray("sourceNotes") ?: JSONArray()
            if (notes.length() > 0) {
                Text("AI source suggestions — verify every reference", fontWeight = FontWeight.SemiBold)
                for (i in 0 until notes.length()) Text("• " + notes.optString(i), style = MaterialTheme.typography.bodySmall)
            }
        }
        else -> {
            Text(output.optString("customerProblem"), style = MaterialTheme.typography.bodySmall)
            if (output.optString("productPositioning").isNotBlank()) {
                Text("Product positioning", fontWeight = FontWeight.SemiBold)
                Text(output.optString("productPositioning"), style = MaterialTheme.typography.bodySmall)
            }
            if (output.optString("differentiation").isNotBlank()) {
                Text("Why this product is useful", fontWeight = FontWeight.SemiBold)
                Text(output.optString("differentiation"), style = MaterialTheme.typography.bodySmall)
            }
            if (output.optString("marketResearchSummary").isNotBlank()) {
                Text("Market research summary", fontWeight = FontWeight.SemiBold)
                Text(output.optString("marketResearchSummary"), style = MaterialTheme.typography.bodySmall)
            }
            val files = output.optJSONArray("files") ?: JSONArray()
            for (i in 0 until files.length()) {
                val file = files.optJSONObject(i) ?: continue
                Text("File: " + file.optString("name"), fontWeight = FontWeight.SemiBold)
                Text(file.optString("content"), style = MaterialTheme.typography.bodySmall)
            }
            Text(output.optString("instructions"), style = MaterialTheme.typography.bodySmall)
            Text("Listing description", fontWeight = FontWeight.SemiBold)
            Text(output.optString("listingDescription"), style = MaterialTheme.typography.bodySmall)
            val keywords = output.optJSONArray("keywords") ?: JSONArray()
            Text("Keywords: " + (0 until keywords.length()).joinToString(", ") { keywords.optString(it) }, style = MaterialTheme.typography.bodySmall)
        }
    }
    val limitations = output.optJSONArray("limitations") ?: JSONArray()
    if (limitations.length() > 0) {
        Text("Limitations", fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.error)
        for (i in 0 until limitations.length()) Text("• " + limitations.optString(i), style = MaterialTheme.typography.bodySmall)
    }
}
