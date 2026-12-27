package com.myearning.ai

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.delay

private val Purple = Color(0xFF7047E8)
private val Blue = Color(0xFF168FE5)
private val Teal = Color(0xFF00A98F)
private val Amber = Color(0xFFFFA33B)
private val Muted = Color(0xFF687386)
private val Page = Color(0xFFF5F3FF)

class MainActivity : ComponentActivity() {
    private var openTradingFromNotification by mutableStateOf(false)
    private var openPublishingFromOAuth by mutableStateOf(false)
    private var publishingOAuthReturnCount by mutableStateOf(0)

    private fun isPublishingOAuthReturn(intent: Intent?): Boolean {
        val uri = intent?.data ?: return false
        return uri.scheme == "myearningai" && uri.host == "oauth" && uri.path == "/success" &&
            uri.getQueryParameter("platform") in setOf("youtube", "gumroad")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        openTradingFromNotification = intent?.getBooleanExtra("open_trading", false) == true
        openPublishingFromOAuth = isPublishingOAuthReturn(intent)
        if (openPublishingFromOAuth) publishingOAuthReturnCount = 1
        AgentSyncScheduler.ensureScheduled(this)
        setContent {
            MyEarningApp(
                openTradingFromNotification = openTradingFromNotification,
                openPublishingFromOAuth = openPublishingFromOAuth,
                publishingOAuthReturnCount = publishingOAuthReturnCount,
                onTradingDestinationConsumed = { openTradingFromNotification = false },
                onPublishingDestinationConsumed = { openPublishingFromOAuth = false }
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra("open_trading", false)) openTradingFromNotification = true
        if (isPublishingOAuthReturn(intent)) {
            openPublishingFromOAuth = true
            publishingOAuthReturnCount += 1
        }
    }
}

private data class Idea(val title: String, val category: String, val demand: String, val competition: String, val source: String)

private data class ShortDraft(
    val date: String,
    val topic: String,
    val hook: String,
    val script: String,
    val title: String,
    val description: String,
    val status: String
)

private fun readShortDraft(context: Context): ShortDraft? {
    val raw = accountPrefs(context).getString("short_draft", null) ?: return null
    return try {
        val o = JSONObject(raw)
        ShortDraft(
            o.optString("date"), o.optString("topic"), o.optString("hook"),
            o.optString("script"), o.optString("title"), o.optString("description"),
            o.optString("status", "Draft saved")
        )
    } catch (_: Exception) { null }
}

private fun writeShortDraft(context: Context, draft: ShortDraft) {
    val value = JSONObject().apply {
        put("date", draft.date); put("topic", draft.topic); put("hook", draft.hook)
        put("script", draft.script); put("title", draft.title)
        put("description", draft.description); put("status", draft.status)
    }
    val prefs = accountPrefs(context)
    prefs.edit().putString("short_draft", value.toString()).apply()

    // Keep one review-queue item per calendar day; updating today's candidate updates the same item.
    val queue = try { JSONArray(prefs.getString("approval_queue", "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
    val id = "short_${draft.date}"
    val updated = JSONArray()
    var found = false
    for (i in 0 until queue.length()) {
        val item = queue.getJSONObject(i)
        if (item.optString("id") == id) {
            item.put("title", draft.title.ifBlank { draft.topic })
            item.put("details", "Review today's 40-second Short draft, facts, sources and copyright before production.")
            if (item.optString("status") == "Pending") item.put("status", "Pending")
            found = true
        }
        updated.put(item)
    }
    if (!found) updated.put(JSONObject().put("id", id).put("type", "youtube_short")
        .put("title", draft.title.ifBlank { draft.topic })
        .put("details", "Review today's 40-second Short draft, facts, sources and copyright before production.")
        .put("status", "Pending"))
    prefs.edit().putString("approval_queue", updated.toString()).apply()
}

private fun readIdeas(context: Context): List<Idea> {
    val raw = accountPrefs(context).getString("ideas", "[]") ?: "[]"
    return try {
        val array = JSONArray(raw)
        (0 until array.length()).map { i ->
            val o = array.getJSONObject(i)
            Idea(o.optString("title"), o.optString("category"), o.optString("demand"), o.optString("competition"), o.optString("source"))
        }
    } catch (_: Exception) { emptyList() }
}

private fun writeIdeas(context: Context, ideas: List<Idea>) {
    val array = JSONArray()
    ideas.forEach { idea ->
        array.put(JSONObject().apply {
            put("title", idea.title); put("category", idea.category); put("demand", idea.demand)
            put("competition", idea.competition); put("source", idea.source)
        })
    }
    accountPrefs(context).edit().putString("ideas", array.toString()).apply()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MyEarningApp(
    openTradingFromNotification: Boolean = false,
    openPublishingFromOAuth: Boolean = false,
    publishingOAuthReturnCount: Int = 0,
    onTradingDestinationConsumed: () -> Unit = {},
    onPublishingDestinationConsumed: () -> Unit = {}
) {
    val context = LocalContext.current
    var page by rememberSaveable { mutableStateOf("Home") }

    val connectionStore = remember { AgentConnectionStore(context) }
    var unlocked by remember { mutableStateOf(connectionStore.isDeviceTrusted()) }

    // Android system Back should navigate through the app hierarchy, not finish the Activity.
    // Home remains the root screen; only Back from Home exits the app.
    BackHandler(enabled = unlocked && page != "Home") {
        page = when (page) {
            "Research" -> "More"
            "Publishing Performance", "Studios", "More", "Approvals" -> "Home"
            "Book Studio", "Product Studio", "Shorts Studio", "Long Video Studio", "Trading", "Exness Trading Studio" -> "Studios"
            "Published History", "Settings", "Agent Connection" -> "More"
            "Finance" -> "Agent Connection"
            else -> "Home"
        }
    }
    var pendingTradingDestination by remember { mutableStateOf(openTradingFromNotification) }
    var pendingPublishingDestination by remember { mutableStateOf(openPublishingFromOAuth) }
    var ideas by remember(connectionStore.userId()) { mutableStateOf(readIdeas(context)) }
    val agentApi = remember { AgentApiClient(connectionStore) }
    var paused by rememberSaveable(connectionStore.userId()) { mutableStateOf(accountPrefs(context).getBoolean("paused", true)) }

    LaunchedEffect(openTradingFromNotification) {
        if (openTradingFromNotification) {
            pendingTradingDestination = !unlocked
            if (unlocked) page = "Trading"
            onTradingDestinationConsumed()
        }
    }

    LaunchedEffect(openPublishingFromOAuth) {
        if (openPublishingFromOAuth) {
            pendingPublishingDestination = !unlocked
            if (unlocked) page = "Agent Connection"
            onPublishingDestinationConsumed()
        }
    }

    val nav = listOf("Home", "Publishing Performance", "Studio", "More")
    val navIcons = listOf(Icons.Default.Home, Icons.Default.BarChart, Icons.Default.MenuBook, Icons.Default.MoreHoriz)

    MaterialTheme(colorScheme = lightColorScheme(
        primary = Purple,
        secondary = Blue,
        tertiary = Teal,
        background = Page,
        surface = Color.White,
        surfaceVariant = Color(0xFFF0ECFF),
        onPrimary = Color.White
    )) {
        if (!unlocked) {
            PassphraseGateScreen(
                onUnlocked = {
                    unlocked = true
                    page = when {
                        pendingTradingDestination -> "Trading"
                        pendingPublishingDestination -> "Agent Connection"
                        else -> "Home"
                    }
                    pendingTradingDestination = false
                    pendingPublishingDestination = false
                }
            )
        } else {
        Scaffold(
            containerColor = Page,
            topBar = {
                CenterAlignedTopAppBar(
                    title = { Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("MyEarning AI", fontWeight = FontWeight.Bold)
                        Text("Your digital business assistant", style = MaterialTheme.typography.labelSmall, color = Muted)
                    } },
                    actions = { IconButton(onClick = { page = "Settings" }) { Icon(Icons.Default.Settings, "Settings") } },
                    colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Color.White)
                )
            },
            bottomBar = {
                NavigationBar(containerColor = Color.White) {
                    nav.forEachIndexed { i, label ->
                        NavigationBarItem(
                            selected = page == label || (label == "Studio" && page in listOf("Studios", "Book Studio", "Product Studio", "Shorts Studio", "Long Video Studio", "Trading", "Exness Trading Studio")),
                            onClick = { page = if (label == "Studio") "Studios" else label },
                            icon = { Icon(navIcons[i], null) },
                            label = { Text(label, fontWeight = if (page == label) FontWeight.SemiBold else FontWeight.Normal) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = Purple,
                                selectedTextColor = Purple,
                                indicatorColor = Color(0xFFECE5FF),
                                unselectedIconColor = Muted,
                                unselectedTextColor = Muted
                            )
                        )
                    }
                }
            }
        ) { padding ->
            Box(Modifier.fillMaxSize().padding(padding)) {
                when (page) {
                    "Home" -> HomeScreen(ideas.size, paused, agentApi, connectionStore.isConfigured(), { page = "Research" }, { page = "Studios" }, { page = "Approvals" })
                    "Publishing Performance" -> PublishingPerformanceScreen { page = "Home" }
                    "Research" -> ResearchScreen(ideas, agentApi, connectionStore.isConfigured()) { idea ->
                        if (ideas.none { it.title.equals(idea.title, ignoreCase = true) }) {
                            ideas = ideas + idea
                            writeIdeas(context, ideas)
                        }
                    }
                    "Studios" -> StudiosScreen({ page = "Book Studio" }, { page = "Product Studio" }, { page = "Shorts Studio" }, { page = "Long Video Studio" }, { page = "Trading" })
                    "Shorts Studio" -> AutonomousStudioScreen("YouTube Shorts Studio", { page = "Studios" }, { page = "Approvals" }, { page = "Agent Connection" })
                    "Long Video Studio" -> AutonomousStudioScreen("YouTube Long Video Studio", { page = "Studios" }, { page = "Approvals" }, { page = "Agent Connection" })
                    "Book Studio" -> AutonomousStudioScreen("Book Publishing Studio", { page = "Studios" }, { page = "Approvals" }, { page = "Agent Connection" })
                    "Product Studio" -> AutonomousStudioScreen("Digital Product Studio", { page = "Studios" }, { page = "Approvals" }, { page = "Agent Connection" })
                    "More" -> MoreScreen { page = it }
                    "Approvals" -> ApprovalCenterScreen { page = it }
                    "Published History" -> PublishedHistoryScreen({ page = "More" }) { page = it }
                    "Agent Connection" -> AgentConnectionScreen({ page = "More" }, { unlocked = false }, publishingOAuthReturnCount)
                    "Finance" -> SalesFinanceScreen { page = "Agent Connection" }
                    "Trading" -> TradingAssistantScreen({ page = "Studios" }, { page = "Agent Connection" }, { page = "Exness Trading Studio" })
                    "Exness Trading Studio" -> ExnessTradingStudioScreen({ page = "Trading" }, agentApi, connectionStore.isConfigured())
                    "Settings" -> SettingsScreen(paused, {
                        paused = it
                        accountPrefs(context).edit().putBoolean("paused", it).apply()
                    })
                }
            }
        }
        }
    }

}

@Composable
private fun HomeScreen(count: Int, paused: Boolean, api: AgentApiClient, connected: Boolean, research: () -> Unit, studios: () -> Unit, approvals: () -> Unit) {
    var metrics by remember { mutableStateOf<JSONObject?>(null) }
    var metricsLoading by remember { mutableStateOf(false) }
    var metricsMessage by remember { mutableStateOf("Dashboard metrics have not been loaded.") }
    var sequenceOverview by remember { mutableStateOf<JSONObject?>(null) }
    val executor = remember { java.util.concurrent.Executors.newSingleThreadExecutor() }

    fun refreshMetrics() {
        if (!connected || metricsLoading) {
            if (!connected) metricsMessage = "Connect your account to load private dashboard metrics."
            return
        }
        metricsLoading = true
        executor.execute {
            try {
                val result = api.dashboardSnapshot()
                val sequenceResult = try { api.sequenceOverview() } catch (_: Exception) { null }
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    metrics = result
                    sequenceOverview = sequenceResult
                    metricsMessage = "Updated " + result.optString("updatedAt", "")
                    metricsLoading = false
                }
            } catch (error: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    metricsMessage = error.message ?: "Dashboard metrics unavailable. Tap refresh to retry."
                    metricsLoading = false
                }
            }
        }
    }
    DisposableEffect(executor) { onDispose { executor.shutdownNow() } }
    LaunchedEffect(connected) {
        refreshMetrics()
        while (connected) {
            delay(60_000)
            refreshMetrics()
        }
    }

    val books = metrics?.optInt("publishedBooks")?.toString() ?: "—"
    val products = metrics?.optInt("publishedProducts")?.toString() ?: "—"
    val sales = metrics?.optInt("recordedSales")?.toString() ?: "—"
    val awaiting = metrics?.optInt("awaitingReview") ?: 0

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item {
            Text("Build your publishing business", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Research opportunities, create useful products and manage your workflow in one place.", color = Muted)
        }
        item {
            val queue = sequenceOverview?.optJSONArray("queue") ?: JSONArray()
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Schedule, null, tint = Purple)
                        Spacer(Modifier.width(8.dp))
                        Text("Shared generation sequence", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        TextButton(onClick = { refreshMetrics() }, enabled = connected && !metricsLoading) {
                            Icon(Icons.Default.Refresh, null)
                            Text("Refresh")
                        }
                    }
                    Text("All three accounts • Saudi time (UTC+3). Start and Approval Center times are estimates, not guarantees.", color = Muted, style = MaterialTheme.typography.bodySmall)
                    val active = sequenceOverview?.optJSONObject("active")
                    if (active != null) {
                        Text("Currently running: " + active.optString("account") + " • " + active.optString("studio").replaceFirstChar { it.uppercase() }, color = Teal, fontWeight = FontWeight.SemiBold)
                    }
                    if (queue.length() == 0) {
                        Text("No eligible task is currently in the shared queue. It may be waiting for the next daily plan, automation to be enabled, or free Gemini quota.", color = Muted, style = MaterialTheme.typography.bodySmall)
                    } else {
                        for (index in 0 until minOf(queue.length(), 8)) {
                            val item = queue.optJSONObject(index) ?: continue
                            Divider(color = Color(0xFFECEAF2))
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text((index + 1).toString() + ". " + item.optString("account") + (if (item.optBoolean("isYourAccount")) " (you)" else "") + " • " + item.optString("studio").replaceFirstChar { it.uppercase() }, fontWeight = FontWeight.SemiBold)
                                Text(if (item.optString("status") == "running") "Status: Running" else "Status: Waiting in queue", color = if (item.optString("status") == "running") Teal else Muted, style = MaterialTheme.typography.bodySmall)
                                val start = item.optString("estimatedStartAt")
                                val approval = item.optString("estimatedApprovalAt")
                                if (start.isNotBlank()) Text("Estimated start: " + formatSequenceTime(start), style = MaterialTheme.typography.bodySmall)
                                if (approval.isNotBlank()) Text("Estimated Approval Center arrival: " + formatSequenceTime(approval), style = MaterialTheme.typography.bodySmall)
                                else Text("Approval Center arrival: estimate unavailable until recent generation timing is available.", color = Muted, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                    Text(sequenceOverview?.optString("note").orEmpty().ifBlank { "Queue information is temporarily unavailable. Refresh to try again." }, color = Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item { Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Metric("Books published", books, Icons.Default.MenuBook, Modifier.weight(1f))
            Metric("Products published", products, Icons.Default.Inventory2, Modifier.weight(1f))
        } }
        item { Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Metric("Recorded sales", sales, Icons.Default.Payments, Modifier.weight(1f))
            Metric("Research ideas", count.toString(), Icons.Default.Lightbulb, Modifier.weight(1f))
        } }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text(metricsMessage, style = MaterialTheme.typography.bodySmall, color = Muted)
                    Text("Published counts and sales entries are read from this account only. Sales count means actual recorded ledger entries, not estimated income.", style = MaterialTheme.typography.bodySmall, color = Muted)
                    OutlinedButton(onClick = { refreshMetrics() }, enabled = connected && !metricsLoading, modifier = Modifier.fillMaxWidth()) {
                        if (metricsLoading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Icon(Icons.Default.Refresh, null)
                        Spacer(Modifier.width(8.dp))
                        Text(if (metricsLoading) "Refreshing…" else "Refresh dashboard")
                    }
                    if (awaiting > 0) Text("$awaiting draft(s) waiting for your review in Approval Center.", color = Purple, fontWeight = FontWeight.SemiBold)
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (paused) Icons.Default.PauseCircle else Icons.Default.PlayCircle, null, tint = Purple)
                        Spacer(Modifier.width(8.dp))
                        Text(if (paused) "Automation is paused" else "Automation is enabled", fontWeight = FontWeight.SemiBold)
                    }
                    Text("Unlock with your private passphrase. Each account has its own Gemini key and workspace. The owner can migrate existing data once from Account & AI Provider. Automation stays paused until you explicitly enable it.", color = Muted)
                    Text("Publishing and financial actions always require your confirmation.", color = Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item { Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = research, modifier = Modifier.weight(1f)) { Icon(Icons.Default.Search, null); Spacer(Modifier.width(6.dp)); Text("Research") }
            OutlinedButton(onClick = studios, modifier = Modifier.weight(1f)) { Icon(Icons.Default.MenuBook, null); Spacer(Modifier.width(6.dp)); Text("Studios") }
        } }
        item {
            Card(Modifier.fillMaxWidth().clickable(onClick = approvals), colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.VerifiedUser, null, tint = Purple); Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Approval Center", fontWeight = FontWeight.SemiBold)
                        Text(if (awaiting > 0) "$awaiting item(s) awaiting your decision." else "No public action can run without your approval.", color = Muted, style = MaterialTheme.typography.bodySmall)
                    }
                    Icon(Icons.Default.ChevronRight, null)
                }
            }
        }
    }
}

private fun formatSequenceTime(value: String): String = try {
    DateTimeFormatter.ofPattern("EEE, dd MMM • hh:mm a").withZone(ZoneId.of("Asia/Riyadh")).format(Instant.parse(value))
} catch (_: Exception) { value }

@Composable
private fun Metric(title: String, value: String, icon: ImageVector, modifier: Modifier) {
    Card(modifier, colors = CardDefaults.cardColors(containerColor = Color.White), shape = RoundedCornerShape(18.dp)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Icon(icon, null, tint = when (title) {
                "Books published" -> Purple
                "Products published" -> Teal
                "Recorded sales" -> Amber
                else -> Blue
            })
            Text(value, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, color = Color(0xFF25243A))
            Text(title, style = MaterialTheme.typography.bodySmall, color = Muted)
        }
    }
}

@Composable
private fun ResearchScreen(ideas: List<Idea>, api: AgentApiClient, connected: Boolean, saveIdea: (Idea) -> Unit) {
    var researchItems by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var researchStatus by remember { mutableStateOf("Research signals have not been loaded yet.") }
    var refreshedAt by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    val executor = remember { java.util.concurrent.Executors.newSingleThreadExecutor() }

    fun refreshResearch() {
        if (!connected) {
            researchStatus = "Connect your private agent account in More → Account & AI to load live research."
            return
        }
        if (loading) return
        loading = true
        researchStatus = "Fetching public research signals…"
        executor.execute {
            try {
                val response = api.researchSnapshot()
                val array = response.optJSONArray("ideas") ?: JSONArray()
                val loaded = (0 until array.length()).mapNotNull { array.optJSONObject(it) }
                val status = response.optString("status", "unknown")
                val time = response.optString("retrievedAt", "")
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    researchItems = loaded
                    refreshedAt = time
                    researchStatus = when (status) {
                        "live_signals" -> "Live public trend signals loaded. These are discovery clues, not verified sales demand."
                        "evergreen_fallback" -> "Live trend feeds were unavailable. Showing clearly labelled evergreen ideas instead."
                        else -> "Research status: $status"
                    }
                    loading = false
                }
            } catch (error: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    researchStatus = error.message ?: "Could not load research. Please retry."
                    loading = false
                }
            }
        }
    }

    DisposableEffect(executor) {
        onDispose { executor.shutdownNow() }
    }
    LaunchedEffect(connected) { refreshResearch() }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            Text("Opportunity Research", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Fresh public signals for topic discovery across five regions. No paid research API or Gemini call is used here.", color = Muted)
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(researchStatus, style = MaterialTheme.typography.bodyMedium)
                    if (refreshedAt.isNotBlank()) Text("Last checked: $refreshedAt", style = MaterialTheme.typography.labelSmall, color = Muted)
                    Button(onClick = { refreshResearch() }, enabled = connected && !loading, modifier = Modifier.fillMaxWidth()) {
                        if (loading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Icon(Icons.Default.Refresh, null)
                        Spacer(Modifier.width(8.dp))
                        Text(if (loading) "Refreshing…" else "Refresh research")
                    }
                }
            }
        }
        if (researchItems.isEmpty() && !loading) {
            item {
                EmptyScreen(Icons.Default.Search, "No live research signals yet", if (connected) "Tap Refresh research to try the public feeds again. If feeds are unavailable, the app will show an evergreen fallback when available." else "Connect the agent account to load account-scoped research.")
            }
        }
        items(researchItems) { item ->
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(item.optString("title"), fontWeight = FontWeight.Bold)
                    Text(item.optString("category"), color = Purple, style = MaterialTheme.typography.labelMedium)
                    Text("Region: " + item.optString("region", "General"), style = MaterialTheme.typography.bodySmall, color = Muted)
                    Text(item.optString("signal"), style = MaterialTheme.typography.bodySmall)
                    Text("Competition: " + item.optString("competition"), style = MaterialTheme.typography.bodySmall, color = Muted)
                    val source = item.optString("source")
                    if (source.isNotBlank()) Text("Source: $source", style = MaterialTheme.typography.labelSmall, color = Blue)
                    Text("Research only • Not verified sales demand", color = Color(0xFF9A6700), style = MaterialTheme.typography.labelSmall)
                    OutlinedButton(onClick = { saveIdea(Idea(item.optString("title"), item.optString("category"), item.optString("signal"), item.optString("competition"), source)) }) { Text(if (ideas.any { it.title.equals(item.optString("title"), ignoreCase = true) }) "Saved" else "Save idea") }
                }
            }
        }
        if (ideas.isNotEmpty()) {
            item { Text("Your saved ideas", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
            items(ideas) { idea ->
                Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(idea.title, fontWeight = FontWeight.Bold)
                        Text(idea.category, color = Purple, style = MaterialTheme.typography.labelMedium)
                        Text("Demand: ${idea.demand.ifBlank { "Not researched" }}", color = Muted, style = MaterialTheme.typography.bodySmall)
                        Text("Competition: ${idea.competition.ifBlank { "Not researched" }}", color = Muted, style = MaterialTheme.typography.bodySmall)
                        if (idea.source.isNotBlank()) Text("Source: ${idea.source}", color = Blue, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        item {
            Text("How to read this research: Google Trends and public RSS topics are discovery signals only. MyEarning AI does not claim verified buyer intent, competitor sales, conversion rates or guaranteed income.", style = MaterialTheme.typography.bodySmall, color = Muted)
        }
    }
}

@Composable
private fun StudiosScreen(books: () -> Unit, products: () -> Unit, shorts: () -> Unit, longVideos: () -> Unit, trading: () -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item { Text("Creation Studios", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold); Text("Choose what you want to create. Nothing is published automatically.", color = Muted) }
        item { StudioCard("Book Publishing Studio", "Two quality-checked eBooks are scheduled every 30 days, separately from the product and YouTube sequence.", Icons.Default.MenuBook, books) }
        item { StudioCard("Digital Product Studio", "Demand-led templates, printables, educational kits and other useful downloads. No fixed per-studio quantity cap.", Icons.Default.Inventory2, products) }
        item { StudioCard("YouTube Shorts Studio", "Vertical 9:16 videos, short narration and captions. Shorts always use the Shorts workflow.", Icons.Default.SmartDisplay, shorts) }
        item { StudioCard("YouTube Long Video Studio", "Separate 5–10 minute landscape videos with full narration, chapters, 8–12 scenes and independent quality checks.", Icons.Default.VideoLibrary, longVideos) }
    }
}


@Composable
private fun ShortsStudioScreen(openApprovals: () -> Unit) {
    val context = LocalContext.current
    val today = java.time.LocalDate.now().toString()
    val saved = remember { readShortDraft(context) }
    val isToday = saved?.date == today
    var topic by rememberSaveable { mutableStateOf(if (isToday) saved?.topic.orEmpty() else "") }
    var hook by rememberSaveable { mutableStateOf(if (isToday) saved?.hook.orEmpty() else "") }
    var script by rememberSaveable { mutableStateOf(if (isToday) saved?.script.orEmpty() else "") }
    var title by rememberSaveable { mutableStateOf(if (isToday) saved?.title.orEmpty() else "") }
    var description by rememberSaveable { mutableStateOf(if (isToday) saved?.description.orEmpty() else "") }
    var status by rememberSaveable { mutableStateOf(if (isToday) saved?.status ?: "Not started" else "Not started") }
    var savedForToday by rememberSaveable { mutableStateOf(isToday && saved != null) }
    val wordCount = script.trim().split(Regex("\\s+")).filter { it.isNotBlank() }.size
    val hasSavedToday = savedForToday

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text("YouTube Shorts Studio", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Daily creator workspace • English • 40-second target", color = Muted)
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color(0xFFEAF2FF))) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Daily limit: 1 candidate", fontWeight = FontWeight.Bold, color = Blue)
                    Text("This local studio lets you prepare and save one candidate for today. It does not fetch trends, generate AI content, render a video or upload to YouTube yet.", color = Color(0xFF31577F), style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item {
            OutlinedTextField(topic, { topic = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Topic / category") }, placeholder = { Text("Science, AI & tech, history, mysteries, useful life hacks…") }, minLines = 1)
        }
        item {
            OutlinedTextField(hook, { hook = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Opening hook") }, placeholder = { Text("The first 2–3 seconds should make viewers curious.") }, minLines = 2)
        }
        item {
            OutlinedTextField(script, { script = it }, modifier = Modifier.fillMaxWidth(), label = { Text("English voiceover script") }, placeholder = { Text("Write the narration here…") }, minLines = 5)
            Text("$wordCount words • Aim roughly 80–100 words for a 40-second narration; actual timing depends on speaking pace.", color = Muted, style = MaterialTheme.typography.bodySmall)
        }
        item {
            OutlinedTextField(title, { title = it }, modifier = Modifier.fillMaxWidth(), label = { Text("YouTube title") }, singleLine = true)
        }
        item {
            OutlinedTextField(description, { description = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Description and hashtags") }, minLines = 3)
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Preview checklist", fontWeight = FontWeight.Bold)
                    Text("• One clear idea and original script")
                    Text("• Fact-check claims and source notes before production")
                    Text("• Check copyright, safety and misleading-content risks")
                    Text("• Add visuals, narration, captions and thumbnail before approval")
                    Text("• Public upload remains disabled until you approve the final video")
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Today's draft status", fontWeight = FontWeight.Bold)
                    Text(status, color = Purple, fontWeight = FontWeight.SemiBold)
                    Text(if (hasSavedToday) "One candidate is already saved for $today. You can update this same candidate; a second one cannot be created today." else "No candidate saved for $today yet.", color = Muted, style = MaterialTheme.typography.bodySmall)
                    Button(
                        onClick = {
                            val updated = ShortDraft(today, topic.trim(), hook.trim(), script.trim(), title.trim(), description.trim(), "Draft saved locally")
                            writeShortDraft(context, updated)
                            status = updated.status
                            savedForToday = true
                        },
                        enabled = topic.isNotBlank() && hook.isNotBlank() && script.isNotBlank() && title.isNotBlank(),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Icon(Icons.Default.Save, null); Spacer(Modifier.width(8.dp))
                        Text(if (hasSavedToday) "Update today's candidate" else "Save today's candidate")
                    }
                }
            }
        }
        item {
            Text("Saved inside this app on this phone. Saving also adds today's candidate to the local Approval Center. Trend research, AI video rendering and YouTube upload are not connected yet.", color = Muted, style = MaterialTheme.typography.bodySmall)
            OutlinedButton(onClick = openApprovals, modifier = Modifier.fillMaxWidth()) { Text("Open Approval Center") }
        }
    }
}

@Composable
private fun AppOpportunityScreen(back: () -> Unit, openConnection: () -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  All studios") }
            Text("Android App Opportunity Studio", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Monthly global opportunity research", color = Muted)
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Not active yet", fontWeight = FontWeight.Bold, color = Color(0xFF9A6700))
                    Text("The monthly opportunity research and app-build workflow has not been connected to the backend. No idea is being researched or built automatically yet.", color = Muted)
                    Text("The agent will only recommend an opportunity when evidence is strong enough. App creation, Play Console changes and public release will always require your separate approval.", color = Muted, style = MaterialTheme.typography.bodySmall)
                    OutlinedButton(onClick = openConnection, modifier = Modifier.fillMaxWidth()) { Icon(Icons.Default.Cloud, null); Spacer(Modifier.width(8.dp)); Text("Agent connection setup") }
                }
            }
        }
    }
}

@Composable
private fun StudioCard(title: String, description: String, icon: ImageVector, click: () -> Unit) {
    Card(Modifier.fillMaxWidth().clickable(onClick = click), colors = CardDefaults.cardColors(containerColor = Color.White)) {
        Row(Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = when {
                title.contains("Book", ignoreCase = true) -> Purple
                title.contains("Product", ignoreCase = true) -> Teal
                title.contains("Short", ignoreCase = true) -> Blue
                else -> Amber
            }, modifier = Modifier.size(34.dp)); Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) { Text(title, fontWeight = FontWeight.Bold); Text(description, color = Muted, style = MaterialTheme.typography.bodySmall) }
            Icon(Icons.Default.ChevronRight, null)
        }
    }
}

@Composable
private fun StudioScreen(title: String, subtitle: String, steps: List<String>, back: () -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  All studios") }; Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold); Text(subtitle, color = Muted) }
        items(steps) { step ->
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Default.RadioButtonUnchecked, null, tint = Purple); Spacer(Modifier.width(10.dp)); Text(step) }
            }
        }
        item { Text("Generation and export workflows are being integrated. Marketplace publishing and payment imports are not connected; review every output before use.", color = Muted, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
private fun MoreScreen(navigate: (String) -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { Text("Business Management", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold); Text("Manage research, approvals, records and agent preferences.", color = Muted) }
        item { MenuItem("Opportunity Research", "View public research signals and saved ideas", Icons.Default.Search) { navigate("Research") } }
        item { MenuItem("YouTube Shorts Studio", "Sequence: two digital products, one Short, then one long video", Icons.Default.SmartDisplay) { navigate("Shorts Studio") } }
        item { MenuItem("Account & AI Provider", "Sign in and securely connect your Gemini free-tier key", Icons.Default.Cloud) { navigate("Agent Connection") } }
        item { MenuItem("Approval Center", "Review actions requiring your permission", Icons.Default.VerifiedUser) { navigate("Approvals") } }
        item { MenuItem("Published History", "View YouTube and Gumroad publishing results", Icons.Default.History) { navigate("Published History") } }
        item { MenuItem("Sales & Finance", "Track actual sales, fees and refunds", Icons.Default.AccountBalanceWallet) { navigate("Finance") } }
        item { MenuItem("Settings", "Automation pause, budget and privacy", Icons.Default.Settings) { navigate("Settings") } }
    }
}

@Composable
private fun MenuItem(title: String, subtitle: String, icon: ImageVector, click: () -> Unit) {
    Card(Modifier.fillMaxWidth().clickable(onClick = click), colors = CardDefaults.cardColors(containerColor = Color.White)) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = Purple); Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) { Text(title, fontWeight = FontWeight.SemiBold); Text(subtitle, color = Muted, style = MaterialTheme.typography.bodySmall) }
            Icon(Icons.Default.ChevronRight, null)
        }
    }
}


@Composable
private fun SettingsScreen(paused: Boolean, changePaused: (Boolean) -> Unit) {
    val context = LocalContext.current
    val agentStore = remember { AgentConnectionStore(context) }
    val executor = remember { java.util.concurrent.Executors.newSingleThreadExecutor() }
    var notificationsAllowed by remember {
        mutableStateOf(
            Build.VERSION.SDK_INT < 33 ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        )
    }
    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted -> notificationsAllowed = granted }
    var remoteStatus by remember { mutableStateOf(if (agentStore.isConfigured()) "Account session is saved on this device. Server status is checked when you change a control." else "Sign in under More → Account & AI Provider to control server-side automation.") }
    LaunchedEffect(agentStore.userId()) {
        if (agentStore.isConfigured()) {
            remoteStatus = "Loading server automation status…"
            executor.execute {
                try {
                    val serverPaused = AgentApiClient(agentStore).automationPaused()
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        changePaused(serverPaused)
                        remoteStatus = if (serverPaused) "Server automation is paused." else "Server automation is enabled."
                    }
                } catch (e: Exception) {
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        remoteStatus = "Could not load server automation status: ${e.message}"
                    }
                }
            }
        }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Text("Settings & Safety", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold); Text("Starting budget: \$0. No paid action is enabled.", color = Muted) }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) { Text("Pause automation", fontWeight = FontWeight.SemiBold); Text("Future scheduled jobs remain paused until configured.", color = Muted, style = MaterialTheme.typography.bodySmall) }
                    Switch(checked = paused, onCheckedChange = { value ->
                        changePaused(value)
                        if (agentStore.isConfigured()) {
                            remoteStatus = "Updating server pause control…"
                            executor.execute {
                                try {
                                    AgentApiClient(agentStore).setAutomationPaused(value)
                                    android.os.Handler(android.os.Looper.getMainLooper()).post { remoteStatus = if (value) "Server automation paused." else "Server automation enabled." }
                                } catch (e: Exception) {
                                    android.os.Handler(android.os.Looper.getMainLooper()).post { remoteStatus = "Server update failed: ${e.message}" }
                                }
                            }
                        } else remoteStatus = "Local setting saved. Connect the backend later to control scheduled jobs."
                    })
                }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(enabled = agentStore.isConfigured(), onClick = {
                    changePaused(true)
                    remoteStatus = "Activating emergency stop…"
                    executor.execute {
                        try {
                            AgentApiClient(agentStore).emergencyStop()
                            android.os.Handler(android.os.Looper.getMainLooper()).post { remoteStatus = "Emergency stop active. Manual and scheduled generation are blocked." }
                        } catch (e: Exception) {
                            android.os.Handler(android.os.Looper.getMainLooper()).post { remoteStatus = "Emergency stop failed: ${e.message}" }
                        }
                    }
                }, modifier = Modifier.weight(1f)) { Text("Emergency stop") }
                OutlinedButton(enabled = agentStore.isConfigured(), onClick = {
                    remoteStatus = "Clearing emergency stop; automation will remain paused…"
                    executor.execute {
                        try {
                            AgentApiClient(agentStore).clearEmergencyStop()
                            android.os.Handler(android.os.Looper.getMainLooper()).post { remoteStatus = "Emergency stop cleared. Automation remains paused until you unpause it." }
                        } catch (e: Exception) {
                            android.os.Handler(android.os.Looper.getMainLooper()).post { remoteStatus = "Could not clear emergency stop: ${e.message}" }
                        }
                    }
                }, modifier = Modifier.weight(1f)) { Text("Clear stop") }
            }
        }
        item { Text(remoteStatus, color = Muted, style = MaterialTheme.typography.bodySmall) }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Agent result notifications", fontWeight = FontWeight.SemiBold)
                    Text(
                        if (notificationsAllowed) "Notifications are enabled. Android can alert you when a draft or a verified XAUUSD setup is ready for review."
                        else "Allow notifications for review-ready drafts and verified XAUUSD setups.",
                        color = Muted,
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedButton(
                        enabled = !notificationsAllowed && Build.VERSION.SDK_INT >= 33,
                        onClick = { notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) },
                        modifier = Modifier.fillMaxWidth()
                    ) { Text(if (notificationsAllowed) "Notifications enabled" else "Enable app notifications") }
                }
            }
        }
        item { InfoCard("Budget cap", "\$0", "No paid API, hosting, advertising or marketplace expenses without permission.") }
        item { InfoCard("Publishing protection", "Approval required", "Public publishing, paid promotion, refunds, withdrawals and legal declarations stay under your control.") }
        item { InfoCard("Account connection", if (agentStore.isConfigured()) "Session saved" else "Not signed in", "Your account session is encrypted with Android Keystore. Provider API keys remain encrypted on the server and are not stored in the APK.") }
        item { InfoCard("Backend", "Cloudflare Worker deployed", "Sign in and check Account & AI Provider readiness. Automation remains paused until you explicitly enable it.") }
    }
}

@Composable
private fun InfoCard(title: String, value: String, description: String) {
    Card(colors = CardDefaults.cardColors(containerColor = Color.White)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(title, color = Muted, style = MaterialTheme.typography.labelMedium)
            Text(value, fontWeight = FontWeight.Bold)
            Text(description, color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun EmptyScreen(icon: ImageVector, title: String, description: String) {
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(icon, null, tint = Purple, modifier = Modifier.size(42.dp))
            Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text(description, color = Muted, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun AddIdeaDialog(onClose: () -> Unit, onSave: (Idea) -> Unit) {
    var title by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("Book idea") }
    var demand by remember { mutableStateOf("") }
    var competition by remember { mutableStateOf("") }
    var source by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Add research idea") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                OutlinedTextField(title, { title = it }, label = { Text("Idea title *") }, singleLine = true)
                OutlinedTextField(category, { category = it }, label = { Text("Category") }, singleLine = true)
                OutlinedTextField(demand, { demand = it }, label = { Text("Demand evidence (optional)") })
                OutlinedTextField(competition, { competition = it }, label = { Text("Competition notes (optional)") })
                OutlinedTextField(source, { source = it }, label = { Text("Source URL (optional)") }, singleLine = true)
            }
        },
        confirmButton = { Button(enabled = title.isNotBlank(), onClick = { onSave(Idea(title.trim(), category.trim(), demand.trim(), competition.trim(), source.trim())) }) { Text("Save idea") } },
        dismissButton = { TextButton(onClick = onClose) { Text("Cancel") } }
    )
}
