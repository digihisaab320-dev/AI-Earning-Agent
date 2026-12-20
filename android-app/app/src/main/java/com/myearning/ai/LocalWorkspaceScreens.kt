package com.myearning.ai

import android.content.Context
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import android.os.Handler
import android.net.Uri
import android.widget.MediaController
import android.widget.VideoView
import android.os.Looper
import java.util.concurrent.Executors
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

private fun prefs(context: Context) = accountPrefs(context)

@Composable
fun WorkspaceEditorScreen(key: String, title: String, label: String, hint: String, back: () -> Unit) {
    val context = LocalContext.current
    val raw = remember(key) { prefs(context).getString("workspace_$key", null) }
    val saved = remember(raw) { try { raw?.let { JSONObject(it) } } catch (_: Exception) { null } }
    var name by remember(key) { mutableStateOf(saved?.optString("name").orEmpty()) }
    var audience by remember(key) { mutableStateOf(saved?.optString("audience").orEmpty()) }
    var plan by remember(key) { mutableStateOf(saved?.optString("plan").orEmpty()) }
    var notes by remember(key) { mutableStateOf(saved?.optString("notes").orEmpty()) }
    var status by remember(key) { mutableStateOf(saved?.optString("status", "Not started") ?: "Not started") }
    var message by remember { mutableStateOf("") }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  All studios") }
            Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Local workspace • Saved on this device", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Current status: $status", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                    OutlinedTextField(value = name, onValueChange = { name = it }, modifier = Modifier.fillMaxWidth(), label = { Text(label) }, singleLine = true)
                    OutlinedTextField(value = audience, onValueChange = { audience = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Target reader / customer") }, minLines = 2)
                    OutlinedTextField(value = plan, onValueChange = { plan = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Research, outline and deliverables") }, placeholder = { Text(hint) }, minLines = 5)
                    OutlinedTextField(value = notes, onValueChange = { notes = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Sources, validation and quality notes") }, minLines = 3)
                    Button(onClick = {
                        val obj = JSONObject().put("name", name).put("audience", audience).put("plan", plan).put("notes", notes).put("status", "Draft saved")
                        prefs(context).edit().putString("workspace_$key", obj.toString()).apply()
                        status = "Draft saved"; message = "Draft saved on this device."
                    }, enabled = name.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Save, null); Spacer(Modifier.width(8.dp)); Text("Save draft") }
                    OutlinedButton(onClick = {
                        val obj = JSONObject().put("name", name).put("audience", audience).put("plan", plan).put("notes", notes).put("status", "Awaiting review")
                        prefs(context).edit().putString("workspace_$key", obj.toString()).apply()
                        val queue = JSONArray(prefs(context).getString("approval_queue", "[]") ?: "[]")
                        val id = "${key}_${System.currentTimeMillis()}"
                        queue.put(JSONObject().put("id", id).put("type", key).put("title", name).put("details", "Review this draft before any external publishing or release.").put("status", "Pending"))
                        prefs(context).edit().putString("approval_queue", queue.toString()).apply()
                        status = "Awaiting review"; message = "Added to the local Approval Center."
                    }, enabled = name.isNotBlank() && plan.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Send, null); Spacer(Modifier.width(8.dp)); Text("Send draft to Approval Center") }
                    if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item { Text("This workspace saves editable planning content locally. It does not generate a finished book/product/app or publish anything.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
fun ApprovalCenterScreen(openStudio: (String) -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    // Keep destructive account actions independent from long-running Short preview rendering.
    val deleteExecutor = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(deleteExecutor) {
        onDispose { deleteExecutor.shutdown() }
    }
    val connected = remember { store.isConfigured() }
    var refresh by remember { mutableIntStateOf(0) }
    var serverJobs by remember { mutableStateOf<List<AgentJob>>(emptyList()) }
    var serverLoading by remember { mutableStateOf(false) }
    var serverMessage by remember { mutableStateOf(if (connected) "Loading generated content for review…" else "Connect your existing agent account to see generated content reviews here.") }
    var reviewingId by remember { mutableStateOf<String?>(null) }
    var shortPreviews by remember { mutableStateOf<Map<String, File>>(emptyMap()) }
    var shortPreviewMessages by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var preparingShorts by remember { mutableStateOf<Set<String>>(emptySet()) }
    var longPreviews by remember { mutableStateOf<Map<String, File>>(emptyMap()) }
    var preparingLongVideos by remember { mutableStateOf<Set<String>>(emptySet()) }
    var longPreviewMessages by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var detailLoadingIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var detailMessages by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var selectedVideoPreview by remember { mutableStateOf<Triple<String, File, Boolean>?>(null) }
    var selectedDeleteJob by remember { mutableStateOf<AgentJob?>(null) }

    fun prepareJobPreview(job: AgentJob, retry: Boolean = false) {
        val artifact = job.artifact ?: return
        val isLongVideo = artifact.optJSONObject("output")?.optString("format") == "youtube_long"
        if (isLongVideo) {
            val saved = LongVideoRenderService.savedResult(context, job.id)
            val savedFile = saved?.optString("filePath").orEmpty().takeIf { it.isNotBlank() }?.let(::File)
            val output = artifact.optJSONObject("output")
            val savedDescription = saved?.optString("description").orEmpty()
            val savedAssets = saved?.optJSONArray("mediaAssets")
            val scenes = output?.optJSONArray("scenes")
            val expectedScenes = scenes?.length() ?: 0
            val expectedDurationMs = if (scenes == null) 0L else
                (0 until scenes.length()).sumOf { scenes.optJSONObject(it)?.optInt("seconds", 0)?.toLong() ?: 0L } * 1000L
            val savedMediaValid = try {
                android.media.MediaMetadataRetriever().run {
                    try {
                        setDataSource(savedFile?.absolutePath ?: "")
                        val duration = extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                        val hasVideo = extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes"
                        val hasAudio = extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
                        hasVideo && hasAudio && duration in 300_000L..600_000L &&
                            duration >= expectedDurationMs * 88L / 100L && duration <= expectedDurationMs * 112L / 100L
                    } finally { release() }
                }
            } catch (_: Exception) { false }
            if (saved?.optString("status") == "complete" && savedFile?.isFile == true &&
                savedFile.length() > 300_000L && savedMediaValid &&
                savedDescription.contains("Visual credits (") &&
                savedAssets != null && savedAssets.length() == expectedScenes) {
                output?.put("description", savedDescription)
                output?.put("mediaAssets", savedAssets)
                output?.put("visualsReady", true)
                longPreviews = longPreviews + (job.id to savedFile)
                longPreviewMessages = longPreviewMessages - job.id
                preparingLongVideos = preparingLongVideos - job.id
                return
            }
            if (saved != null && !retry) {
                val savedMessage = saved.optString("message").ifBlank {
                    if (saved.optString("status") == "complete") "The saved MP4 file is missing or incomplete. Retry preview preparation." else "Video preview preparation failed. Retry to try again."
                }
                longPreviewMessages = longPreviewMessages + (job.id to savedMessage)
                preparingLongVideos = preparingLongVideos - job.id
                return
            }
            if (job.id in longPreviews || job.id in preparingLongVideos) return
            longPreviewMessages = longPreviewMessages - job.id
            preparingLongVideos = preparingLongVideos + job.id
            try {
                LongVideoRenderService.start(context, job.id, artifact)
            } catch (error: Exception) {
                preparingLongVideos = preparingLongVideos - job.id
                serverMessage = error.message ?: "Long-video preview could not start."
            }
        } else {
            if (job.id in shortPreviews || job.id in preparingShorts) return
            shortPreviewMessages = shortPreviewMessages - job.id
            preparingShorts = preparingShorts + job.id
            try {
                executor.execute {
                    try {
                        artifact.put("jobId", job.id)
                        ShortVideoRenderer(context, api).render(artifact) { file, result ->
                            Handler(Looper.getMainLooper()).post {
                                preparingShorts = preparingShorts - job.id
                                if (file != null && file.isFile && file.length() > 100_000L) {
                                    shortPreviews = shortPreviews + (job.id to file)
                                    shortPreviewMessages = shortPreviewMessages - job.id
                                    serverMessage = "Playable Short preview is ready."
                                } else {
                                    val detail = result.ifBlank { "Renderer finished without creating a playable MP4." }
                                    shortPreviewMessages = shortPreviewMessages + (job.id to detail)
                                    serverMessage = "Short preview preparation failed: $detail"
                                }
                            }
                        }
                    } catch (error: Exception) {
                        val detail = error.message ?: error.javaClass.simpleName
                        Handler(Looper.getMainLooper()).post {
                            preparingShorts = preparingShorts - job.id
                            shortPreviewMessages = shortPreviewMessages + (job.id to detail)
                            serverMessage = "Short preview preparation failed: $detail"
                        }
                    }
                }
            } catch (error: Exception) {
                preparingShorts = preparingShorts - job.id
                val detail = error.message ?: "Could not queue Short preview rendering."
                shortPreviewMessages = shortPreviewMessages + (job.id to detail)
                serverMessage = "Short preview preparation failed: $detail"
            }
        }
    }

    fun loadJobDetails(job: AgentJob) {
        if (job.artifact != null || job.id in detailLoadingIds) return
        detailLoadingIds = detailLoadingIds + job.id
        detailMessages = detailMessages - job.id
        executor.execute {
            try {
                val detailed = api.getJob(job.id)
                Handler(Looper.getMainLooper()).post {
                    serverJobs = serverJobs.map { if (it.id == job.id) detailed else it }
                    detailLoadingIds = detailLoadingIds - job.id
                }
            } catch (error: Exception) {
                Handler(Looper.getMainLooper()).post {
                    detailLoadingIds = detailLoadingIds - job.id
                    detailMessages = detailMessages + (job.id to (error.message ?: "Could not load this draft."))
                }
            }
        }
    }

    val latestServerJobs by rememberUpdatedState(serverJobs)
    DisposableEffect(context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action != LongVideoRenderService.ACTION_RESULT) return
                val jobId = intent.getStringExtra(LongVideoRenderService.EXTRA_JOB_ID) ?: return
                val status = intent.getStringExtra(LongVideoRenderService.EXTRA_STATUS).orEmpty()
                val message = intent.getStringExtra(LongVideoRenderService.EXTRA_MESSAGE).orEmpty()
                val path = intent.getStringExtra(LongVideoRenderService.EXTRA_FILE_PATH).orEmpty()
                val description = intent.getStringExtra(LongVideoRenderService.EXTRA_DESCRIPTION).orEmpty()
                val mediaAssetsJson = intent.getStringExtra(LongVideoRenderService.EXTRA_MEDIA_ASSETS).orEmpty()
                serverJobs = latestServerJobs.map { job ->
                    if (job.id == jobId) {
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
                preparingLongVideos = preparingLongVideos - jobId
                val file = path.takeIf { it.isNotBlank() }?.let(::File)
                if (status == "complete" && file?.isFile == true && file.length() > 300_000L) {
                    longPreviews = longPreviews + (jobId to file)
                    longPreviewMessages = longPreviewMessages - jobId
                } else {
                    longPreviewMessages = longPreviewMessages + (jobId to message.ifBlank { "Renderer returned $status without a playable MP4." })
                    serverMessage = "Long-video preview: " + message
                }
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(LongVideoRenderService.ACTION_RESULT), ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }

    fun loadServerReviews() {
        if (!store.isConfigured()) {
            serverMessage = "Agent account is not connected on this device. Local planning drafts remain available below."
            return
        }
        serverLoading = true
        executor.execute {
            try {
                val studios = listOf("book", "product", "shorts")
                val allJobs = studios.flatMap { api.listJobSummaries(it) }
                    .filter { it.status == "ready_for_review" && it.reviewDecision != "rejected" }
                    .sortedByDescending { it.id }
                Handler(Looper.getMainLooper()).post {
                    serverJobs = allJobs
                    val pendingCount = allJobs.count { it.reviewDecision.isBlank() }
                    val approvedCount = allJobs.count { it.reviewDecision == "approved" }
                    serverMessage = "$pendingCount draft(s) waiting for review • $approvedCount approved and awaiting next step."
                    serverLoading = false
                }
            } catch (error: Exception) {
                Handler(Looper.getMainLooper()).post {
                    serverMessage = error.message ?: "Could not load generated content reviews."
                    serverLoading = false
                }
            }
        }
    }

    fun reviewServerJob(job: AgentJob, approve: Boolean) {
        reviewingId = job.id
        executor.execute {
            try {
                val reviewResult = api.review(job.id, approve)
                val allJobs = listOf("book", "product", "shorts").flatMap { api.listJobSummaries(it) }
                    .filter { it.status == "ready_for_review" && it.reviewDecision != "rejected" }
                    .sortedByDescending { it.id }
                Handler(Looper.getMainLooper()).post {
                    serverJobs = allJobs
                    reviewingId = null
                    serverMessage = if (approve) {
                        "Draft approved. The 24-hour generation cap is tracked separately; publishing still requires separate confirmation."
                    } else if (reviewResult.optBoolean("replacementQueued")) {
                        "Draft rejected. A fresh replacement draft has been generated and added to Approval Center."
                    } else {
                        "Draft rejected. Replacement was not generated: " + reviewResult.optString("replacementReason", "check agent connection and provider settings")
                    }
                    allJobs.filter { it.studio == "shorts" && it.artifact != null }.forEach { prepareJobPreview(it) }
                }
            } catch (error: Exception) {
                Handler(Looper.getMainLooper()).post {
                    reviewingId = null
                    serverMessage = error.message ?: "Review action failed."
                }
            }
        }
    }

    fun deleteServerJob(job: AgentJob) {
        reviewingId = job.id
        deleteExecutor.execute {
            try {
                val result = api.deleteJob(job.id)
                if (!result.optBoolean("ok") || !result.optBoolean("deleted")) {
                    throw IllegalStateException(result.optString("error").ifBlank { "DELETE_NOT_CONFIRMED" })
                }
                val refreshedJobs = listOf("book", "product", "shorts").flatMap { api.listJobSummaries(it) }
                    .filter { it.status == "ready_for_review" && it.reviewDecision != "rejected" }
                    .sortedByDescending { it.id }
                shortPreviews[job.id]?.delete()
                longPreviews[job.id]?.delete()
                LongVideoRenderService.deleteSavedResult(context, job.id)
                Handler(Looper.getMainLooper()).post {
                    serverJobs = refreshedJobs
                    shortPreviews = shortPreviews - job.id
                    shortPreviewMessages = shortPreviewMessages - job.id
                    longPreviews = longPreviews - job.id
                    preparingShorts = preparingShorts - job.id
                    preparingLongVideos = preparingLongVideos - job.id
                    longPreviewMessages = longPreviewMessages - job.id
                    detailMessages = detailMessages - job.id
                    detailLoadingIds = detailLoadingIds - job.id
                    selectedDeleteJob = null
                    reviewingId = null
                    serverMessage = "Draft permanently deleted from this account. Other accounts and publishing records were not changed."
                }
            } catch (error: Exception) {
                Handler(Looper.getMainLooper()).post {
                    reviewingId = null
                    serverMessage = error.message ?: "Could not delete this draft."
                }
            }
        }
    }

    fun previewServerJob(job: AgentJob) {
        val artifact = job.artifact
        if (artifact == null) {
            loadJobDetails(job)
            return
        }
        val format = artifact.optJSONObject("output")?.optString("format").orEmpty()
        if (format == "youtube_long" || job.studio == "shorts") {
            prepareJobPreview(job)
        } else {
            serverMessage = "Full draft preview is displayed in this project card."
        }
    }

    val localQueue = remember(refresh) {
        try {
            val arr = JSONArray(prefs(context).getString("approval_queue", "[]") ?: "[]")
            (0 until arr.length()).map { arr.getJSONObject(it) }
        } catch (_: Exception) { emptyList() }
    }

    LaunchedEffect(Unit) { loadServerReviews() }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text("Approval Center", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Generated content reviews are loaded from your connected agent account. Approval only records your content decision; it does not publish or spend money.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Generated content • Book, Digital Product, Shorts & Long Videos", fontWeight = FontWeight.Bold)
                    Text(serverMessage, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                    OutlinedButton(onClick = { loadServerReviews() }, enabled = connected && !serverLoading && reviewingId == null, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.Default.Refresh, null); Spacer(Modifier.width(8.dp)); Text(if (serverLoading) "Refreshing…" else "Refresh generated reviews")
                    }
                }
            }
        }
        val pendingJobs = serverJobs.filter { it.reviewDecision.isBlank() }
        val approvedJobs = serverJobs.filter { it.reviewDecision == "approved" }
        if (pendingJobs.isEmpty() && approvedJobs.isEmpty() && !serverLoading) {
            item { Text("No generated drafts are waiting for review or publishing.", modifier = Modifier.padding(horizontal = 4.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        if (pendingJobs.isNotEmpty()) item {
            Text("Waiting for your approval", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }
        items(pendingJobs, key = { it.id }) { job ->
            val isLongVideo = job.artifact?.optJSONObject("output")?.optString("format") == "youtube_long"
            Card {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text(job.title.ifBlank { "Untitled generated draft" }, fontWeight = FontWeight.Bold)
                    Text(if (isLongVideo) "YOUTUBE LONG VIDEO" else job.studio.replace('_', ' ').uppercase(), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelSmall)
                    if (job.summary.isNotBlank()) Text(job.summary, style = MaterialTheme.typography.bodySmall)
                    if (job.studio == "shorts") ShortApprovalPreview(job, api)
                    Text("Status: Waiting for content review", fontWeight = FontWeight.SemiBold)
                    if (job.artifact == null) {
                        if (job.id in detailLoadingIds) {
                            LinearProgressIndicator(Modifier.fillMaxWidth())
                            Text("Loading this draft only…", style = MaterialTheme.typography.bodySmall)
                        } else {
                            detailMessages[job.id]?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                            OutlinedButton(onClick = { loadJobDetails(job) }, modifier = Modifier.fillMaxWidth()) {
                                Icon(Icons.Default.Visibility, null); Spacer(Modifier.width(8.dp)); Text("Preview full draft")
                            }
                        }
                    } else {
                        val artifact = job.artifact
                        if (job.studio == "shorts") {
                            val isLongVideo = artifact.optJSONObject("output")?.optString("format") == "youtube_long"
                            val previewFile = if (isLongVideo) longPreviews[job.id] else shortPreviews[job.id]
                            when {
                                previewFile != null -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    ShortVideoPreview(previewFile, autoPlay = false, landscape = isLongVideo, allowFullscreen = false)
                                    OutlinedButton(onClick = { selectedVideoPreview = Triple(job.id, previewFile, isLongVideo) }, modifier = Modifier.fillMaxWidth()) {
                                        Icon(Icons.Default.OpenInFull, null); Spacer(Modifier.width(8.dp)); Text("Play full screen")
                                    }
                                }
                                isLongVideo && job.id in preparingLongVideos -> {
                                    LinearProgressIndicator(Modifier.fillMaxWidth())
                                    Text("Preparing one long-video preview on this device…", style = MaterialTheme.typography.bodySmall)
                                }
                                !isLongVideo && job.id in preparingShorts -> {
                                    LinearProgressIndicator(Modifier.fillMaxWidth())
                                    Text("Preparing playable Short preview…", style = MaterialTheme.typography.bodySmall)
                                }
                                isLongVideo -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(longPreviewMessages[job.id]?.let { "Preview preparation failed: $it" } ?: "This draft needs an on-device MP4 render before it can play.", style = MaterialTheme.typography.bodySmall, color = if (longPreviewMessages.containsKey(job.id)) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                                    OutlinedButton(onClick = { prepareJobPreview(job, retry = longPreviewMessages.containsKey(job.id)) }, modifier = Modifier.fillMaxWidth()) {
                                        Icon(Icons.Default.PlayArrow, null); Spacer(Modifier.width(8.dp)); Text(if (longPreviewMessages.containsKey(job.id)) "Retry video preview" else "Prepare video preview")
                                    }
                                }
                                else -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    val previewError = shortPreviewMessages[job.id]
                                    Text(
                                        previewError?.let { "Preview preparation failed: $it" }
                                            ?: "Prepare a playable MP4 preview before reviewing this Short.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (previewError != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    OutlinedButton(onClick = { prepareJobPreview(job, retry = previewError != null) }, modifier = Modifier.fillMaxWidth()) {
                                        Text(if (previewError != null) "Retry Short preview" else "Prepare Short preview")
                                    }
                                }
                            }
                        }
                        ArtifactPreview(job.studio, artifact)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { previewServerJob(job) }, enabled = reviewingId == null, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.Visibility, null); Spacer(Modifier.width(5.dp)); Text("Preview")
                        }
                        OutlinedButton(onClick = { selectedDeleteJob = job }, enabled = reviewingId == null && job.id !in preparingShorts && job.id !in preparingLongVideos, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.DeleteOutline, null); Spacer(Modifier.width(5.dp)); Text("Delete", color = MaterialTheme.colorScheme.error)
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { reviewServerJob(job, true) }, enabled = reviewingId == null && job.artifact != null, modifier = Modifier.weight(1f)) { Text(if (reviewingId == job.id) "Saving…" else "Approve draft") }
                        OutlinedButton(onClick = { reviewServerJob(job, false) }, enabled = reviewingId == null && job.artifact != null, modifier = Modifier.weight(1f)) { Text("Reject") }
                    }
                }
            }
        }
        if (approvedJobs.isNotEmpty()) item {
            Divider()
            Text("Approved • Ready for next step", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text("These drafts stay here after approval. Open the matching studio to prepare and publish them with a separate confirmation.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        items(approvedJobs, key = { "approved_" + it.id }) { job ->
            val isLongVideo = job.artifact?.optJSONObject("output")?.optString("format") == "youtube_long"
            val studioPage = when {
                job.studio == "product" -> "Product Studio"
                isLongVideo -> "Long Video Studio"
                job.studio == "shorts" -> "Shorts Studio"
                else -> "Book Studio"
            }
            val studioLabel = when {
                job.studio == "product" -> "Continue to Digital Product Studio"
                isLongVideo -> "Continue to Long Video Studio"
                job.studio == "shorts" -> "Continue to Shorts Studio"
                else -> "Continue to eBook Studio"
            }
            Card {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text(job.title.ifBlank { "Untitled generated draft" }, fontWeight = FontWeight.Bold)
                    Text(if (isLongVideo) "YOUTUBE LONG VIDEO" else job.studio.replace('_', ' ').uppercase(), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelSmall)
                    if (job.summary.isNotBlank()) Text(job.summary, style = MaterialTheme.typography.bodySmall)
                    if (job.studio == "shorts") ShortApprovalPreview(job, api)
                    Text("✓ Approved • Publishing not yet authorized", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                    job.artifact?.let { ArtifactPreview(job.studio, it) }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { previewServerJob(job) }, enabled = reviewingId == null, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.Visibility, null); Spacer(Modifier.width(5.dp)); Text("Preview")
                        }
                        OutlinedButton(onClick = { selectedDeleteJob = job }, enabled = reviewingId == null && job.id !in preparingShorts && job.id !in preparingLongVideos, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.DeleteOutline, null); Spacer(Modifier.width(5.dp)); Text("Delete", color = MaterialTheme.colorScheme.error)
                        }
                    }
                    Button(onClick = { openStudio(studioPage) }, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.Default.ArrowForward, null)
                        Spacer(Modifier.width(8.dp))
                        Text(studioLabel)
                    }
                }
            }
        }
        item {
            Divider()
            Text("Local planning drafts", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text("These are notes saved manually on this phone. They are separate from generated agent jobs above.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
        if (localQueue.isEmpty()) item { Text("No local planning drafts waiting for review.", color = MaterialTheme.colorScheme.onSurfaceVariant) }
        items(localQueue, key = { it.optString("id") }) { item ->
            val status = item.optString("status", "Pending")
            Card {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text(item.optString("title"), fontWeight = FontWeight.Bold)
                    Text(item.optString("type").replace('_', ' ').uppercase(), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelSmall)
                    Text(item.optString("details"), style = MaterialTheme.typography.bodySmall)
                    Text("Status: $status", fontWeight = FontWeight.SemiBold)
                    if (status == "Pending") Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { updateApproval(context, item.optString("id"), "Approved for next-step review"); refresh++ }) { Text("Approve note") }
                        OutlinedButton(onClick = { updateApproval(context, item.optString("id"), "Rejected"); refresh++ }) { Text("Reject note") }
                    }
                }
            }
        }
    }
    selectedDeleteJob?.let { job ->
        AlertDialog(
            onDismissRequest = { if (reviewingId == null) selectedDeleteJob = null },
            title = { Text("Delete this draft?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("This permanently removes only this project from your connected account.")
                    Text(job.title.ifBlank { "Untitled generated draft" }, fontWeight = FontWeight.SemiBold)
                    Text("Projects in other accounts and projects linked to Gumroad or YouTube publishing are protected.", style = MaterialTheme.typography.bodySmall)
                    Text("This action cannot be undone.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            },
            confirmButton = {
                Button(enabled = reviewingId == null, colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error), onClick = { deleteServerJob(job) }) {
                    Text(if (reviewingId == job.id) "Deleting…" else "Delete permanently")
                }
            },
            dismissButton = { TextButton(enabled = reviewingId == null, onClick = { selectedDeleteJob = null }) { Text("Cancel") } }
        )
    }
    selectedVideoPreview?.let { (jobId, previewFile, isLongVideo) ->
        androidx.compose.ui.window.Dialog(onDismissRequest = { selectedVideoPreview = null }, properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(if (isLongVideo) "YouTube Long Video preview" else "YouTube Short preview", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                        IconButton(onClick = { selectedVideoPreview = null }) { Icon(Icons.Default.Close, contentDescription = "Close full-screen preview") }
                    }
                    Text("Job: $jobId", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = androidx.compose.ui.Alignment.Center) {
                        ShortVideoPreview(previewFile, autoPlay = false, landscape = isLongVideo, allowFullscreen = false)
                    }
                    Text("Use the video controls to play, pause and review before approving.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}


@Composable
private fun ShortApprovalPreview(job: AgentJob, api: AgentApiClient) {
    val context = LocalContext.current
    var previewFile by remember(job.id) { mutableStateOf<java.io.File?>(null) }
    var previewMessage by remember(job.id) { mutableStateOf("Prepare a playable video preview on this device before deciding.") }
    var rendering by remember(job.id) { mutableStateOf(false) }
    var showFullScreen by remember(job.id) { mutableStateOf(false) }

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Video preview", fontWeight = FontWeight.SemiBold)
        if (previewFile != null) {
            AndroidView(
                factory = { viewContext ->
                    VideoView(viewContext).apply {
                        setVideoURI(Uri.fromFile(previewFile))
                        setMediaController(MediaController(viewContext).also { it.setAnchorView(this) })
                        setOnPreparedListener { player -> player.isLooping = true; start() }
                    }
                },
                modifier = Modifier.fillMaxWidth().height(230.dp)
            )
            OutlinedButton(onClick = { showFullScreen = true }, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Default.Fullscreen, null); Spacer(Modifier.width(8.dp)); Text("Watch full screen")
            }
        } else {
            Text(previewMessage, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            Button(
                onClick = {
                    val artifact = job.artifact
                    if (artifact == null) {
                        previewMessage = "This Short has no video scene artifact to preview."
                    } else {
                        rendering = true
                        previewMessage = "Rendering the preview on this phone…"
                        val renderArtifact = JSONObject(artifact.toString()).put("jobId", job.id)
                        Executors.newSingleThreadExecutor().execute {
                            ShortVideoRenderer(context, api).render(renderArtifact) { file, result ->
                                Handler(Looper.getMainLooper()).post {
                                    previewFile = file
                                    previewMessage = result
                                    rendering = false
                                }
                            }
                        }
                    }
                },
                enabled = !rendering && job.artifact != null,
                modifier = Modifier.fillMaxWidth()
            ) {
                Icon(Icons.Default.PlayArrow, null); Spacer(Modifier.width(8.dp))
                Text(if (rendering) "Preparing preview…" else "Generate & play preview")
            }
        }
    }

    if (showFullScreen && previewFile != null) {
        Dialog(onDismissRequest = { showFullScreen = false }, properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(color = MaterialTheme.colorScheme.surface, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { showFullScreen = false }) { Text("Close preview") }
                    }
                    AndroidView(
                        factory = { viewContext ->
                            VideoView(viewContext).apply {
                                setVideoURI(Uri.fromFile(previewFile))
                                setMediaController(MediaController(viewContext).also { it.setAnchorView(this) })
                                setOnPreparedListener { player -> player.isLooping = true; start() }
                            }
                        },
                        modifier = Modifier.fillMaxWidth().height(620.dp)
                    )
                }
            }
        }
    }
}

private fun updateApproval(context: Context, id: String, status: String) {
    val old = JSONArray(prefs(context).getString("approval_queue", "[]") ?: "[]")
    val next = JSONArray()
    for (i in 0 until old.length()) {
        val obj = old.getJSONObject(i)
        if (obj.optString("id") == id) obj.put("status", status)
        next.put(obj)
    }
    prefs(context).edit().putString("approval_queue", next.toString()).apply()
}

private data class LedgerEntry(val id: String, val kind: String, val amount: Double, val note: String)

@Composable
fun FinanceScreen() {
    val context = LocalContext.current
    var refresh by remember { mutableIntStateOf(0) }
    var amount by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    val entries = remember(refresh) {
        try {
            val arr = JSONArray(prefs(context).getString("finance_ledger", "[]") ?: "[]")
            (0 until arr.length()).map { i ->
                val o = arr.getJSONObject(i)
                LedgerEntry(o.optString("id"), o.optString("kind"), o.optDouble("amount"), o.optString("note"))
            }
        } catch (_: Exception) { emptyList() }
    }
    val income = entries.filter { it.kind == "Sale" }.sumOf { it.amount }
    val outflow = entries.filter { it.kind != "Sale" }.sumOf { it.amount }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { Text("Sales & Finance", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold); Text("Manually entered records only — no estimated or fabricated earnings.", color = MaterialTheme.colorScheme.onSurfaceVariant) }
        item {
            Card { Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("Recorded sales: %.2f".format(income), fontWeight = FontWeight.Bold)
                Text("Recorded fees / refunds / expenses: %.2f".format(outflow))
                Text("Net recorded amount: %.2f".format(income - outflow), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
            } }
        }
        item {
            Card { Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Add actual transaction", fontWeight = FontWeight.Bold)
                OutlinedTextField(amount, { amount = it }, Modifier.fillMaxWidth(), label = { Text("Amount (positive number)") }, singleLine = true)
                OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth(), label = { Text("Order, platform or transaction note") }, minLines = 2)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { addLedger(context, "Sale", amount, note); amount = ""; note = ""; refresh++ }, enabled = amount.toDoubleOrNull()?.let { it > 0 } == true) { Text("Record sale") }
                    OutlinedButton(onClick = { addLedger(context, "Expense / fee / refund", amount, note); amount = ""; note = ""; refresh++ }, enabled = amount.toDoubleOrNull()?.let { it > 0 } == true) { Text("Record outflow") }
                }
            } }
        }
        item { Text("Transaction history", fontWeight = FontWeight.Bold) }
        if (entries.isEmpty()) item { Text("No transactions recorded. Add only amounts confirmed in your actual platform statements.", color = MaterialTheme.colorScheme.onSurfaceVariant) }
        items(entries.reversed()) { entry ->
            Card { Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Column(Modifier.weight(1f)) { Text(entry.kind, fontWeight = FontWeight.SemiBold); Text(entry.note.ifBlank { "No note" }, style = MaterialTheme.typography.bodySmall) }
                Text("%.2f".format(entry.amount), fontWeight = FontWeight.Bold)
            } }
        }
    }
}

private fun addLedger(context: Context, kind: String, amount: String, note: String) {
    val arr = JSONArray(prefs(context).getString("finance_ledger", "[]") ?: "[]")
    arr.put(JSONObject().put("id", System.currentTimeMillis().toString()).put("kind", kind).put("amount", amount.toDouble()).put("note", note.trim()))
    prefs(context).edit().putString("finance_ledger", arr.toString()).apply()
}


@Composable
fun PublishedHistoryScreen(back: () -> Unit, openStudio: (String) -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var rows by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf(if (store.isConfigured()) "Loading your account's publishing history…" else "Connect your private agent account to view its publishing history.") }

    fun refreshHistory() {
        if (!store.isConfigured()) {
            message = "Agent account is not connected on this device."
            return
        }
        loading = true
        executor.execute {
            try {
                val response = api.publishingHistory()
                val array = response.optJSONArray("history") ?: JSONArray()
                val loaded = (0 until array.length()).mapNotNull { array.optJSONObject(it) }
                Handler(Looper.getMainLooper()).post {
                    rows = loaded
                    message = if (loaded.isEmpty()) "No publishing records yet. Successful uploads will appear here." else "Showing ${loaded.size} publishing record(s) for this account."
                    loading = false
                }
            } catch (error: Exception) {
                Handler(Looper.getMainLooper()).post {
                    message = error.message ?: "Could not load publishing history."
                    loading = false
                }
            }
        }
    }

    LaunchedEffect(Unit) { refreshHistory() }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  More") }
            Text("Published History", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Published links and failed upload records are private to the connected account.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedButton(onClick = { refreshHistory() }, enabled = store.isConfigured() && !loading, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.Default.Refresh, null); Spacer(Modifier.width(8.dp)); Text(if (loading) "Refreshing…" else "Refresh history")
                    }
                }
            }
        }
        items(rows, key = { it.optString("id") }) { row ->
            val platform = row.optString("platform").uppercase()
            val status = row.optString("status")
            val link = row.optString("externalUrl")
            val title = row.optString("title").takeUnless { it.isBlank() || it.equals("null", true) } ?: "Generated content"
            val date = row.optString("completedAt").takeUnless { it.isBlank() || it.equals("null", true) }
                ?: row.optString("updatedAt").takeUnless { it.isBlank() || it.equals("null", true) }.orEmpty()
            val errorCode = row.optString("errorCode").takeUnless { it.isBlank() || it.equals("null", true) }
            Card {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(platform + if (status == "published") " • Published" else " • " + status.replace('_', ' '), fontWeight = FontWeight.Bold)
                    Text(title, fontWeight = FontWeight.SemiBold)
                    Text("Source job: " + row.optString("sourceJobId"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("Date: " + date, style = MaterialTheme.typography.bodySmall)
                    if (errorCode != null) Text("Error: " + errorCode, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    if (link.startsWith("https://")) {
                        TextButton(onClick = {
                            runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(link))) }
                        }) { Icon(Icons.Default.OpenInNew, null); Text("  Open published link") }
                    }
                    if (status == "failed") {
                        Text("This item remains available in its Studio. Resolve the error, then retry it there.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                        OutlinedButton(onClick = {
                            openStudio(if (platform == "GUMROAD") "Product Studio" else "Shorts Studio")
                        }, modifier = Modifier.fillMaxWidth()) {
                            Icon(Icons.Default.Refresh, null); Spacer(Modifier.width(8.dp)); Text("Retry in Studio")
                        }
                    }
                }
            }
        }
    }
}
