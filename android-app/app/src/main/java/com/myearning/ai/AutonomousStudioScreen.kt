package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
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
    val studioKey = when (studio) { "Book Publishing Studio" -> "book"; "Digital Product Studio" -> "product"; else -> "shorts" }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var connected by remember { mutableStateOf(store.isConfigured()) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf(if (connected) "Loading agent jobs…" else "Connect the agent service to enable autonomous generation.") }
    var scheduleInfo by remember { mutableStateOf("Daily automatic schedule: 6:00 AM–12:00 AM Saudi local time. Tasks run sequentially.") }
    var jobs by remember { mutableStateOf<List<AgentJob>>(emptyList()) }
    var preparedFiles by remember { mutableStateOf<Map<String, File>>(emptyMap()) }
    var preparingIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var preparationMessages by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var youtubeConnected by remember { mutableStateOf(false) }
    var gumroadConnected by remember { mutableStateOf(false) }
    var gumroadDrafts by remember { mutableStateOf<Map<String, JSONObject>>(emptyMap()) }
    var gumroadPriceMinor by remember { mutableStateOf("") }
    var confirmGumroadDraft by remember { mutableStateOf<JSONObject?>(null) }
    var confirmPublishJob by remember { mutableStateOf<AgentJob?>(null) }
    var publishPrivacy by remember { mutableStateOf("private") }
    var shortsDuration by remember { mutableStateOf("25") }
    var shortsLanguage by remember { mutableStateOf("en") }
    var shortsCategory by remember { mutableStateOf("") }
    var shortsPreferencesConfigured by remember { mutableStateOf(false) }
    var shortsPreferencesMessage by remember { mutableStateOf("Choose your channel topic, language and duration, then save.") }
    var shortsLanguageExpanded by remember { mutableStateOf(false) }

    fun runAsync(action: () -> Unit) {
        busy = true
        executor.execute {
            try { action() } catch (e: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post { message = e.message ?: "Agent request failed."; busy = false }
            }
        }
    }
    fun prepareDeliverables(candidates: List<AgentJob>) {
        candidates.filter { it.status == "ready_for_review" && it.artifact != null && !preparedFiles.containsKey(it.id) && it.id !in preparingIds }
            .forEach { job ->
                val artifact = job.artifact ?: return@forEach
                preparingIds = preparingIds + job.id
                preparationMessages = preparationMessages - job.id
                if (studioKey == "shorts") {
                    // Bitmap composition and video preparation must not run on the Compose main thread.
                    executor.execute {
                        ShortVideoRenderer(context).render(artifact) { file, result ->
                            android.os.Handler(android.os.Looper.getMainLooper()).post {
                                preparingIds = preparingIds - job.id
                                preparationMessages = preparationMessages + (job.id to result)
                                if (file != null) preparedFiles = preparedFiles + (job.id to file)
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
                            val refreshedJobs = if (studioKey == "product") api.listJobs(studioKey) else null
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
    fun loadJobs() {
        if (!store.isConfigured()) { connected = false; message = "Agent service is not configured yet."; return }
        runAsync {
            val result = api.listJobs(studioKey)
            val schedule = api.scheduleStatus()
            val savedShortsPreferences = if (studioKey == "shorts") api.shortsPreferences() else null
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
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                youtubeConnected = connectedToYoutube
                gumroadConnected = connectedToGumroad
                gumroadDrafts = draftMap
                jobs = result
                scheduleInfo = schedule
                if (savedShortsPreferences != null) {
                    shortsDuration = savedShortsPreferences.optInt("durationSeconds", 25).toString()
                    shortsLanguage = savedShortsPreferences.optString("language", "en")
                    shortsCategory = savedShortsPreferences.optString("categoryDescription", "")
                    shortsPreferencesConfigured = savedShortsPreferences.optBoolean("configured", false)
                    shortsPreferencesMessage = if (shortsPreferencesConfigured) "Saved preferences are active for future Shorts." else "Set your channel preferences once. The Agent will use them for every future Short."
                }
                connected = true
                message = if (result.isEmpty()) "No agent output yet. Scheduled generation will appear here." else "Loaded ${result.size} recent agent result(s)."
                busy = false
                prepareDeliverables(result)
            }
        }
    }
    LaunchedEffect(studioKey) { if (connected) loadJobs() }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  All studios") }
            Text(studio, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text(if (studioKey == "shorts") "Your saved channel preferences • niche research • your approval before publishing" else "Agent-selected topics • complete draft preview • your approval before publishing", color = MaterialTheme.colorScheme.onSurfaceVariant)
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
        if (studioKey == "shorts") {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Saved Shorts Channel Preferences", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Text("Choose these once. Every future Short will follow this topic, language and exact duration.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        OutlinedTextField(
                            value = shortsDuration,
                            onValueChange = { value -> shortsDuration = value.filter(Char::isDigit).take(2) },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Video duration (5–39 seconds)") },
                            supportingText = { Text("40 seconds is not allowed. Choose the exact target duration.") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                        )
                        Box {
                            OutlinedButton(onClick = { shortsLanguageExpanded = true }, modifier = Modifier.fillMaxWidth()) {
                                Text("Language: " + when (shortsLanguage) { "hi" -> "Hindi"; "ur" -> "Urdu"; else -> "English" })
                            }
                            DropdownMenu(expanded = shortsLanguageExpanded, onDismissRequest = { shortsLanguageExpanded = false }) {
                                DropdownMenuItem(text = { Text("English") }, onClick = { shortsLanguage = "en"; shortsLanguageExpanded = false })
                                DropdownMenuItem(text = { Text("Hindi") }, onClick = { shortsLanguage = "hi"; shortsLanguageExpanded = false })
                                DropdownMenuItem(text = { Text("Urdu") }, onClick = { shortsLanguage = "ur"; shortsLanguageExpanded = false })
                            }
                        }
                        OutlinedTextField(
                            value = shortsCategory,
                            onValueChange = { shortsCategory = it.take(1500) },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Category / channel description") },
                            placeholder = { Text("Example: Urdu science facts explained simply for students, with surprising discoveries and reliable sources.") },
                            supportingText = { Text("Describe the exact kind of Shorts you want. Up to 1,500 characters.") },
                            minLines = 4,
                            maxLines = 7
                        )
                        Text(shortsPreferencesMessage, style = MaterialTheme.typography.bodySmall,
                            color = if (shortsPreferencesConfigured) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                        Button(
                            enabled = connected && !busy && shortsDuration.toIntOrNull()?.let { it in 5..39 } == true && shortsCategory.trim().length >= 10,
                            onClick = {
                                val duration = shortsDuration.toIntOrNull() ?: return@Button
                                runAsync {
                                    val saved = api.saveShortsPreferences(duration, shortsLanguage, shortsCategory.trim())
                                    val prefs = saved.optJSONObject("preferences") ?: JSONObject()
                                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                                        shortsDuration = prefs.optInt("durationSeconds", duration).toString()
                                        shortsLanguage = prefs.optString("language", shortsLanguage)
                                        shortsCategory = prefs.optString("categoryDescription", shortsCategory)
                                        shortsPreferencesConfigured = true
                                        shortsPreferencesMessage = "Saved successfully. New Shorts will follow these preferences."
                                        busy = false
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text(if (shortsPreferencesConfigured) "Save Preferences" else "Save Channel Preferences") }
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
                        Text(if (studioKey == "shorts") "The Agent researches your saved channel description and prepares each Short in your selected language and duration." else "Once connected, the agent selects a topic and creates the draft without asking you to write the idea, title or description.", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        } else {
            items(jobs.size) { index ->
                val job = jobs[index]
                Card {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        Text(job.title.ifBlank { "Agent job" }, fontWeight = FontWeight.Bold)
                        Text("Status: ${job.status.replace('_', ' ')}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                        Text(job.summary, style = MaterialTheme.typography.bodySmall)
                        if (job.errorCode.isNotBlank()) Text(friendlyAgentError(job.errorCode), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        job.artifact?.let { artifact ->
                            ArtifactPreview(studioKey, artifact)
                            ResearchEvidence(artifact)
                            val prepared = preparedFiles[job.id]
                            if (prepared != null) {
                                Text("Complete deliverable ready: ${prepared.name}", fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
                                if (studioKey == "shorts") ShortVideoPreview(prepared)
                                OutlinedButton(onClick = {
                                    try { ArtifactExporter.share(context, prepared, if (studioKey == "shorts") "video/mp4" else "application/zip") }
                                    catch (e: Exception) { preparationMessages = preparationMessages + (job.id to (e.message ?: "Could not share file.")) }
                                }, modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Share, null); Spacer(Modifier.width(8.dp)); Text("Share finished file") }
                            } else if (job.id in preparingIds) {
                                LinearProgressIndicator(Modifier.fillMaxWidth())
                                Text(if (studioKey == "shorts") "Creating the narrated Short at your saved duration and language…" else "Packaging the complete files automatically…", style = MaterialTheme.typography.bodySmall)
                            } else {
                                Text(preparationMessages[job.id] ?: "Preparing the final deliverable…", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                                OutlinedButton(onClick = { prepareDeliverables(listOf(job)) }, modifier = Modifier.fillMaxWidth()) { Text("Retry file preparation") }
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
                            if (!youtubeConnected) {
                                Text("Draft approved. Connect your own YouTube channel before publishing.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                OutlinedButton(onClick = openConnection, modifier = Modifier.fillMaxWidth()) {
                                    Icon(Icons.Default.Cloud, null); Text(" Connect YouTube")
                                }
                            } else if (preparedFiles[job.id] != null) {
                                Button(enabled = !busy, onClick = { publishPrivacy = "private"; confirmPublishJob = job }, modifier = Modifier.fillMaxWidth()) {
                                    Icon(Icons.Default.Publish, null); Text(" Publish to my YouTube channel")
                                }
                            }
                        }
                        if (job.status == "ready_for_review" && job.reviewDecision.isBlank()) {
                            Text("Content approval does not authorize public upload, pricing or account changes.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(enabled = !busy && preparedFiles.containsKey(job.id), onClick = {
                                    runAsync {
                                        api.review(job.id, true)
                                        val updated = api.listJobs(studioKey)
                                        android.os.Handler(android.os.Looper.getMainLooper()).post { jobs = updated; message = "Content review recorded. Publishing is still not authorized."; busy = false }
                                    }
                                }, modifier = Modifier.weight(1f)) { Text("Approve draft") }
                                OutlinedButton(enabled = !busy, onClick = {
                                    runAsync {
                                        api.review(job.id, false)
                                        val updated = api.listJobs(studioKey)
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
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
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
                    Text("This is a separate publishing authorization. The approved 40-second Short will be uploaded to the YouTube channel connected to this MyEarning AI account.")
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
                        val description = output.optString("description").ifBlank { output.optString("summary") }
                        val result = api.uploadYouTubeVideo(selectedPublishJob.id, file, selectedPublishJob.title, description, privacy)
                        val url = result.optString("videoUrl")
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
                            message = if (url.isNotBlank()) "Published successfully: $url" else "YouTube upload completed."
                            busy = false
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
        val results = source.optJSONArray("results")
        if (results != null) {
            for (j in 0 until results.length()) {
                val item = results.optJSONObject(j) ?: continue
                Text(item.optString("title") + " • ratings: " + item.optInt("ratingsCount") + " • " + item.optString("publishedDate"), style = MaterialTheme.typography.bodySmall)
                if (item.optString("url").isNotBlank()) Text(item.optString("url"), style = MaterialTheme.typography.labelSmall)
            }
        }
        Text(source.optString("source"), style = MaterialTheme.typography.labelSmall)
    }
    Text("Research signals are not verified sales data or proof of purchase demand.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}


@Composable
private fun ShortVideoPreview(file: File) {
    AndroidView(
        factory = { ctx ->
            val view = VideoView(ctx)
            val controller = MediaController(ctx)
            controller.setAnchorView(view)
            view.setMediaController(controller)
            view.setVideoURI(Uri.fromFile(file))
            view.setOnPreparedListener { player -> player.isLooping = false; view.start() }
            view
        },
        modifier = Modifier.fillMaxWidth().height(420.dp)
    )
}

@Composable
private fun ArtifactPreview(studio: String, artifact: JSONObject) {
    val output = artifact.optJSONObject("output") ?: return
    Text("Generated preview", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
    when (studio) {
        "shorts" -> {
            val languageLabel = when (output.optString("language", "en")) { "hi" -> "Hindi"; "ur" -> "Urdu"; else -> "English" }
            Text("Saved settings: ${output.optInt("targetDurationSeconds", 0)} sec • $languageLabel", fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
            if (output.optString("categoryDescription").isNotBlank()) {
                Text("Channel category: " + output.optString("categoryDescription"), style = MaterialTheme.typography.bodySmall)
            }
            Text("Topic: " + output.optString("topic"), fontWeight = FontWeight.SemiBold)
            Text("Hook: " + output.optString("hook"))
            Text(output.optString("script"))
            Text("Description: " + output.optString("description"), style = MaterialTheme.typography.bodySmall)
            val scenes = output.optJSONArray("scenes") ?: JSONArray()
            for (i in 0 until scenes.length()) {
                val scene = scenes.optJSONObject(i) ?: continue
                Text("Scene ${i + 1} • ${scene.optString("seconds")} sec", fontWeight = FontWeight.SemiBold)
                Text(scene.optString("visualBrief") + " | Caption: " + scene.optString("caption"), style = MaterialTheme.typography.bodySmall)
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
            val files = output.optJSONArray("files") ?: JSONArray()
            for (i in 0 until files.length()) {
                val file = files.optJSONObject(i) ?: continue
                Text("File: " + file.optString("name"), fontWeight = FontWeight.SemiBold)
                Text(file.optString("content").take(3500), style = MaterialTheme.typography.bodySmall)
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
