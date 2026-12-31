package com.myearning.ai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import java.util.UUID
import java.util.concurrent.Executors


internal fun isTradingHeartbeatFresh(lastHeartbeatAt: String?, nowMillis: Long): Boolean {
    if (lastHeartbeatAt.isNullOrBlank()) return false
    val observedMillis = try {
        java.time.Instant.parse(lastHeartbeatAt).toEpochMilli()
    } catch (_: Exception) {
        return false
    }
    return observedMillis <= nowMillis + 60_000L && nowMillis - observedMillis <= 90_000L
}

internal fun isTradingSessionExpired(expiresAt: String, nowMillis: Long): Boolean {
    val expiryMillis = try {
        java.time.Instant.parse(expiresAt).toEpochMilli()
    } catch (_: Exception) {
        return false
    }
    return expiryMillis <= nowMillis
}

private class TradingSessionStore(context: Context, private val ownerUserId: String) {
    private val prefs = context.getSharedPreferences("exness_trading_session_v1", Context.MODE_PRIVATE)
    private val alias = "myearning_exness_trading_session_v1"

    fun workerUrl(): String = BuildConfig.TRADING_WORKER_URL
    fun saveSession(token: String, expiresAt: String) {
        require(token.length >= 32) { "Trading session token is invalid." }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val combined = cipher.iv + cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit().putString("token_enc", Base64.encodeToString(combined, Base64.NO_WRAP))
            .putString("expires_at", expiresAt).putString("owner_user_id", ownerUserId).apply()
    }
    fun hasStoredSession(): Boolean =
        ownerUserId.isNotBlank() &&
            prefs.getString("owner_user_id", "") == ownerUserId &&
            !prefs.getString("token_enc", null).isNullOrBlank()
    // An expired opaque session is already rejected by the Worker. Do not make
    // logout/account switching depend on remotely revoking a credential that
    // can no longer authenticate. Invalid/missing expiry is NOT treated as expired.
    fun isExpired(): Boolean {
        if (!hasStoredSession()) return false
        val expiry = prefs.getString("expires_at", "") ?: return false
        return isTradingSessionExpired(expiry, System.currentTimeMillis())
    }
    fun sessionToken(): String {
        check(ownerUserId.isNotBlank() && prefs.getString("owner_user_id", "") == ownerUserId) { "TRADING_SESSION_ACCOUNT_MISMATCH" }
        val expiry = prefs.getString("expires_at", "") ?: ""
        val expires = try { java.time.Instant.parse(expiry).toEpochMilli() } catch (_: Exception) { 0L }
        check(expires > System.currentTimeMillis() + 30_000L) { "TRADING_SESSION_EXPIRED" }
        return decryptStoredToken()
    }
    // Used only for the revoke endpoint. The Worker remains authoritative for
    // expiry/revocation and returns alreadyInactive for expired opaque sessions.
    // This lets logout recover from a missing or malformed local expiry value.
    fun revocationToken(): String {
        check(ownerUserId.isNotBlank() && prefs.getString("owner_user_id", "") == ownerUserId) { "TRADING_SESSION_ACCOUNT_MISMATCH" }
        return decryptStoredToken()
    }
    private fun decryptStoredToken(): String {
        val encoded = prefs.getString("token_enc", null) ?: error("TRADING_SESSION_REQUIRED")
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
    }
    fun clear() { prefs.edit().remove("token_enc").remove("expires_at").remove("owner_user_id").apply() }
    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }
}

private class ExnessTradingApi(private val store: TradingSessionStore) {
    private fun request(path: String, method: String, body: JSONObject? = null, headers: Map<String, String> = emptyMap(), allowExpiredForRevocation: Boolean = false): JSONObject {
        val base = store.workerUrl()
        require(base.startsWith("https://")) { "Set the separate Trading Worker HTTPS URL first." }
        val connection = (URL(base + path).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            requestMethod = method
            connectTimeout = 15000
            readTimeout = 20000
            setRequestProperty("Accept", "application/json")
            val bearer = if (allowExpiredForRevocation) store.revocationToken() else store.sessionToken()
            setRequestProperty("Authorization", "Bearer $bearer")
            headers.forEach { (key, value) -> setRequestProperty(key, value) }
            if (body != null) { doOutput = true; setRequestProperty("Content-Type", "application/json") }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val result = try { JSONObject(raw) } catch (_: Exception) { JSONObject() }
            if (code !in 200..299) error(result.optString("error", "Trading API HTTP $code"))
            return result
        } finally { connection.disconnect() }
    }
    fun exchange(identityToken: String): JSONObject {
        val base = store.workerUrl()
        require(base.startsWith("https://")) { "Set the separate Trading Worker HTTPS URL first." }
        val connection = (URL(base + "/v1/session/exchange").openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            requestMethod = "POST"; connectTimeout = 15000; readTimeout = 20000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer $identityToken")
        }
        try {
            val code = connection.responseCode
            val raw = (if (code in 200..299) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
            val result = try { JSONObject(raw) } catch (_: Exception) { JSONObject() }
            if (code !in 200..299) error(result.optString("error", "Trading session exchange failed (HTTP $code)"))
            return result
        } finally { connection.disconnect() }
    }
    fun accounts() = request("/v1/accounts", "GET").optJSONArray("accounts") ?: JSONArray()
    fun createAccount(label: String): JSONObject = request("/v1/accounts", "POST", JSONObject().put("displayLabel", label),
        mapOf("idempotency-key" to UUID.randomUUID().toString().replace("-", ""))).optJSONObject("account") ?: JSONObject()
    fun risk(accountId: String) = request("/v1/accounts/$accountId/risk-profile", "GET").optJSONObject("riskProfile") ?: JSONObject()
    fun dailyRisk(accountId: String) = request("/v1/accounts/$accountId/daily-risk", "GET").optJSONObject("dailyRisk") ?: JSONObject()
    fun saveRisk(accountId: String, risk: Double, daily: Double, maxPositions: Int) =
        request("/v1/accounts/$accountId/risk-profile", "PUT", JSONObject().put("riskPercent", risk)
            .put("dailyLossLimitPercent", daily).put("maxOpenPositions", maxPositions))
    fun confirmRisk(accountId: String, profileVersion: Int) =
        request("/v1/accounts/$accountId/risk-profile/confirm", "POST", JSONObject().put("profileVersion", profileVersion))
    fun pair(accountId: String, label: String) =
        request("/v1/accounts/$accountId/device-pairings", "POST", JSONObject().put("label", label))
    fun devices(accountId: String) = request("/v1/accounts/$accountId/devices", "GET").optJSONArray("devices") ?: JSONArray()
    fun revokeSession(): Boolean = request("/v1/session/revoke", "POST", allowExpiredForRevocation = true).optBoolean("ok")
    fun revokeDevice(accountId: String, deviceId: String) = request("/v1/accounts/$accountId/devices/$deviceId/revoke", "POST")
    fun telemetry(accountId: String) = request("/v1/accounts/$accountId/telemetry", "GET")
    fun snapshot(accountId: String): JSONObject? {
        val response = request("/v1/accounts/$accountId/snapshot", "GET")
        return response.optJSONObject("snapshot")?.apply { put("_snapshot_stale", response.optBoolean("snapshotStale", true)) }
    }
}

internal fun revokeTradingSessionForOwner(context: Context, ownerUserId: String): Boolean {
    if (ownerUserId.isBlank()) return true
    val store = TradingSessionStore(context, ownerUserId)
    if (!store.hasStoredSession()) return true
    // The Worker enforces the same expiresAt timestamp. Once it has passed,
    // remote revoke is unnecessary and would fail authentication by design.
    if (store.isExpired()) return true
    return try {
        ExnessTradingApi(store).revokeSession()
    } catch (_: Exception) {
        false
    }
}

@Composable
fun ExnessTradingStudioScreen(back: () -> Unit, agentApi: AgentApiClient, agentConnected: Boolean) {
    val context = LocalContext.current
    val currentOwnerId = AgentConnectionStore(context).userId()
    val store = remember(context, currentOwnerId) { TradingSessionStore(context, currentOwnerId) }
    val executor = remember(currentOwnerId) { Executors.newSingleThreadExecutor() }
    val main = remember { Handler(Looper.getMainLooper()) }
    var connected by remember(currentOwnerId) { mutableStateOf(false) }
    var loading by remember(currentOwnerId) { mutableStateOf(false) }
    var message by remember(currentOwnerId) { mutableStateOf("Separate Trading Worker is not configured yet.") }
    var accounts by remember(currentOwnerId) { mutableStateOf(listOf<JSONObject>()) }
    var selectedId by remember(currentOwnerId) { mutableStateOf("") }
    var label by remember(currentOwnerId) { mutableStateOf("My Exness Standard") }
    var riskPercent by remember(currentOwnerId) { mutableStateOf("") }
    var dailyLimit by remember(currentOwnerId) { mutableStateOf("") }
    var maxPositions by remember(currentOwnerId) { mutableStateOf("") }
    var riskProfileVersion by remember(currentOwnerId) { mutableIntStateOf(0) }
    var riskProfileConfirmed by remember(currentOwnerId) { mutableStateOf(false) }
    var riskProfileConfirmedAt by remember(currentOwnerId) { mutableStateOf("") }
    var pairingCode by remember(currentOwnerId) { mutableStateOf("") }
    var connectionMode by remember(currentOwnerId) { mutableStateOf("VPS") }
    var devices by remember(currentOwnerId) { mutableStateOf(listOf<JSONObject>()) }
    var accountSnapshot by remember(currentOwnerId) { mutableStateOf<JSONObject?>(null) }
    var dailyRiskSnapshot by remember(currentOwnerId) { mutableStateOf<JSONObject?>(null) }
    var accountTelemetry by remember(currentOwnerId) { mutableStateOf<JSONObject?>(null) }

    // Ignore queued responses from a previous MyEarning account after an account switch.
    fun postForCurrentOwner(action: () -> Unit) {
        main.post {
            if (AgentConnectionStore(context).userId() == currentOwnerId) action()
        }
    }

    fun runTask(action: (ExnessTradingApi) -> Unit) {
        if (loading) return
        loading = true
        message = "Please wait…"
        executor.execute {
            try {
                val api = ExnessTradingApi(store)
                action(api)
            } catch (e: Exception) {
                postForCurrentOwner { loading = false; message = e.message ?: "Trading request failed." }
            }
        }
    }
    fun loadAccounts() {
        // Snapshot the selected account on the UI thread; never read Compose state on the worker.
        val selectedAtStart = selectedId
        runTask { api ->
        val array = api.accounts()
        val list = (0 until array.length()).mapNotNull { array.optJSONObject(it) }
        val chosen = list.firstOrNull { it.optString("id") == selectedAtStart } ?: if (selectedAtStart.isBlank()) list.firstOrNull() else null
        val risk = chosen?.let { api.risk(it.optString("id")) }
        val dev = chosen?.let { api.devices(it.optString("id")) } ?: JSONArray()
        val snap = chosen?.let { api.snapshot(it.optString("id")) }
        val daily = chosen?.let { api.dailyRisk(it.optString("id")) }
        val telemetry = chosen?.let { api.telemetry(it.optString("id")) }
        postForCurrentOwner {
            if (selectedId != selectedAtStart) { loading = false; return@postForCurrentOwner }
            accounts = list
            selectedId = chosen?.optString("id").orEmpty()
            risk?.let {
                val version = it.optInt("profileVersion", 1)
                val confirmed = it.optBoolean("confirmed", false)
                // Version 1 is the backend's unapproved schema placeholder, not an owner choice.
                val ownerConfigured = confirmed || version > 1
                riskPercent = if (ownerConfigured) it.optString("riskPercent", "") else ""
                dailyLimit = if (ownerConfigured) it.optString("dailyLossLimitPercent", "") else ""
                maxPositions = if (ownerConfigured) it.optString("maxOpenPositions", "") else ""
                riskProfileVersion = version
                riskProfileConfirmed = confirmed
                riskProfileConfirmedAt = it.optString("confirmedAt", "")
            }
            devices = (0 until dev.length()).mapNotNull { dev.optJSONObject(it) }
            accountSnapshot = snap
            dailyRiskSnapshot = daily
            accountTelemetry = telemetry
            connected = true; loading = false; message = "Trading account data refreshed. Execution remains disabled."
        }
        }
    }
    fun connectTrading() {
        if (!agentConnected) { message = "Pehle MyEarning account connect karo."; return }
        if (loading) return
        loading = true
        executor.execute {
            try {
                val identity = agentApi.tradingIdentityToken().getString("token")
                val session = ExnessTradingApi(store).exchange(identity)
                // An account switch may happen while the network exchange is in flight.
                // Do not persist the previous owner's session into the shared preference slot.
                if (AgentConnectionStore(context).userId() != currentOwnerId) return@execute
                store.saveSession(session.getString("accessToken"), session.getString("expiresAt"))
                postForCurrentOwner { connected = true; loading = false; message = "Secure Trading session connected."; loadAccounts() }
            } catch (e: Exception) {
                postForCurrentOwner { loading = false; connected = false; message = e.message ?: "Trading connection failed." }
            }
        }
    }
    DisposableEffect(executor) { onDispose { executor.shutdownNow() } }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Text("← Back to studios") }
            Text("Exness Trading Studio", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("MT5 account monitoring • Risk profile • Demo pairing", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Separate Trading backend", fontWeight = FontWeight.Bold)
                    Text("Trusted Trading API: ${BuildConfig.TRADING_WORKER_URL}", style = MaterialTheme.typography.bodySmall)
                    Button(onClick = { connectTrading() }, enabled = !loading && agentConnected, modifier = Modifier.fillMaxWidth()) {
                        Text(if (loading) "Connecting…" else "Connect securely")
                    }
                    Text(message, style = MaterialTheme.typography.bodySmall)
                    Text("Broker password app ya backend mein nahi rakha jata. MT5 terminal mein hi rahega.", style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        if (connected) {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Your Exness Standard DEMO accounts", fontWeight = FontWeight.Bold)
                        OutlinedTextField(label, { label = it }, label = { Text("New account label") }, modifier = Modifier.fillMaxWidth())
                        Button(onClick = {
                            runTask { api ->
                                val account = api.createAccount(label.trim())
                                val id = account.optString("id")
                                val arr = api.accounts()
                                val list = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
                                postForCurrentOwner {
                                    accounts = list; selectedId = id
                                    accountSnapshot = null; dailyRiskSnapshot = null; accountTelemetry = null; devices = emptyList(); pairingCode = ""
                                    riskPercent = ""; dailyLimit = ""; maxPositions = ""
                                    riskProfileVersion = 0; riskProfileConfirmed = false; riskProfileConfirmedAt = ""
                                    loading = false; message = "Private account created. Waiting for its own MT5 heartbeat."
                                }
                            }
                        }, enabled = !loading && label.isNotBlank()) { Text("Add my Exness account") }
                        if (accounts.isEmpty()) Text("No Exness account added yet.")
                    }
                }
            }
            items(accounts, key = { it.optString("id") }) { account ->
                val id = account.optString("id")
                Card {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(account.optString("display_label", "Exness Standard"), fontWeight = FontWeight.Bold)
                        Text("Stored account status (not live connection): " + account.optString("status") + " • Symbol: " + account.optString("trading_symbol", "Waiting for MT5 terminal"))
                        Text("Broker: Exness • Standard account")
                        OutlinedButton(onClick = {
                            selectedId = id
                            accountSnapshot = null; dailyRiskSnapshot = null; accountTelemetry = null; devices = emptyList(); pairingCode = ""
                            riskPercent = ""; dailyLimit = ""; maxPositions = ""
                            riskProfileVersion = 0; riskProfileConfirmed = false; riskProfileConfirmedAt = ""
                            runTask { api ->
                                val risk = api.risk(id); val dev = api.devices(id); val snap = api.snapshot(id); val daily = api.dailyRisk(id); val telemetry = api.telemetry(id)
                                postForCurrentOwner {
                                    val version = risk.optInt("profileVersion", 1)
                                    val confirmed = risk.optBoolean("confirmed", false)
                                    val ownerConfigured = confirmed || version > 1
                                    selectedId = id
                                    riskPercent = if (ownerConfigured) risk.optString("riskPercent", "") else ""
                                    dailyLimit = if (ownerConfigured) risk.optString("dailyLossLimitPercent", "") else ""
                                    maxPositions = if (ownerConfigured) risk.optString("maxOpenPositions", "") else ""
                                    riskProfileVersion = version
                                    riskProfileConfirmed = confirmed
                                    riskProfileConfirmedAt = risk.optString("confirmedAt", "")
                                    devices = (0 until dev.length()).mapNotNull { dev.optJSONObject(it) }
                                    accountSnapshot = snap
                                    dailyRiskSnapshot = daily
                                    accountTelemetry = telemetry
                                    loading = false; message = "Selected account loaded."
                                }
                            }
                        }, enabled = !loading) { Text(if (selectedId == id) "Selected account" else "Select account") }
                    }
                }
            }
            if (selectedId.isNotBlank()) {
                item {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Latest MT5 account snapshot", fontWeight = FontWeight.Bold)
                            val snap = accountSnapshot
                            if (snap == null) {
                                Text("First signed MT5 demo heartbeat ka wait ho raha hai.")
                            } else {
                                val currency = snap.optString("currency", "")
                                if (snap.optBoolean("_snapshot_stale", true)) {
                                    Text("STALE / INVALID SNAPSHOT — heartbeat 90 seconds se purana hai ya timestamp invalid/future hai. Is data ko current mat samajhna.", color = MaterialTheme.colorScheme.error)
                                } else {
                                    Text("Recent MT5 heartbeat received.", color = MaterialTheme.colorScheme.primary)
                                }
                                Text("Balance: ${snap.opt("balance")} $currency")
                                Text("Equity: ${snap.opt("equity")} $currency")
                                Text("Margin: ${snap.opt("margin")} $currency")
                                Text("Free margin: ${snap.opt("free_margin")} $currency")
                                Text("Updated: ${snap.optString("observed_at")}", style = MaterialTheme.typography.bodySmall)
                            }
                            OutlinedButton(onClick = {
                                val accountAtRefresh = selectedId
                                runTask { api ->
                                    val latest = api.snapshot(accountAtRefresh)
                                    val daily = api.dailyRisk(accountAtRefresh)
                                    val telemetry = api.telemetry(accountAtRefresh)
                                    postForCurrentOwner {
                                        if (selectedId == accountAtRefresh) {
                                            accountSnapshot = latest; dailyRiskSnapshot = daily; accountTelemetry = telemetry
                                            message = "Latest MT5 snapshot, positions and daily risk refreshed."
                                        }
                                        loading = false
                                    }
                                }
                            }, enabled = !loading) { Text("Refresh account snapshot") }
                        }
                    }
                }
                item {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                            Text("Open MT5 positions • read-only", fontWeight = FontWeight.Bold)
                            val telemetry = accountTelemetry
                            if (telemetry == null) {
                                Text("Position telemetry abhi load nahi hui.")
                            } else {
                                if (telemetry.optBoolean("positionsStale", true)) {
                                    Text("STALE / EMPTY POSITION SNAPSHOT — current exposure confirm nahi hai.", color = MaterialTheme.colorScheme.error)
                                } else {
                                    Text("Recent signed MT5 position snapshot.", color = MaterialTheme.colorScheme.primary)
                                }
                                val positions = telemetry.optJSONArray("positions") ?: JSONArray()
                                if (positions.length() == 0) Text("No open positions reported by the latest complete MT5 snapshot.")
                                for (index in 0 until positions.length()) {
                                    val position = positions.optJSONObject(index) ?: continue
                                    Text("#${position.optString("broker_position_id")} • ${position.optString("symbol")} • ${position.optString("side").uppercase()}")
                                    Text("Volume: ${position.opt("volume")} • Open: ${position.opt("open_price")} • Current: ${position.opt("current_price")}")
                                    Text("Stop loss: ${position.opt("stop_loss") ?: "Not set"} • Updated: ${position.optString("observed_at")}", style = MaterialTheme.typography.bodySmall)
                                }
                                val meta = telemetry.optJSONObject("symbolMetadata")
                                if (meta == null || telemetry.optBoolean("symbolMetadataStale", true)) {
                                    Text("Broker quote/contract metadata missing or stale.", color = MaterialTheme.colorScheme.error)
                                } else {
                                    Text("Broker quote: Bid ${meta.opt("bid")} • Ask ${meta.opt("ask")} • Spread ${meta.opt("spread_ticks")} ticks")
                                    Text("Contract: tick size ${meta.opt("tick_size")} • tick value/lot ${meta.opt("tick_value_per_lot")} • volume step ${meta.opt("volume_step")}", style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            Text("Monitoring only. This screen cannot place, modify or close trades; execution remains disabled.", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                item {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Informational daily drawdown monitor", fontWeight = FontWeight.Bold)
                            val daily = dailyRiskSnapshot
                            if (daily == null || daily.length() == 0) {
                                Text("Daily loss baseline abhi available nahi hai. Risk gate NO_TRADE rahega.")
                            } else {
                                Text("Maximum daily equity loss: " + (daily.opt("maxDailyLossPercent") ?: "Unavailable") + "%")
                                Text("Configured daily loss limit: " + daily.opt("dailyLossLimitPercent") + "%")
                                Text("Baseline status: " + daily.optString("baselineStatus", "unavailable"))
                                if (daily.optString("baselineStatus") == "first_heartbeat_unverified") {
                                    Text("WARNING: First heartbeat is not verified day-opening equity. This drawdown is informational only; daily-risk authorization remains blocked.", color = MaterialTheme.colorScheme.error)
                                }
                                Text("Observed drawdown check: " + daily.optString("observedDrawdownDecision", "NO_TRADE") + " • " + daily.optString("observedDrawdownReason", "Not verified"))
                                Text("Gate: " + daily.optString("decision") + " • " + daily.optString("reason"),
                                    color = if (daily.optString("decision") == "NO_TRADE") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                                Text("UTC day: " + daily.optString("tradingDayUtc", "Waiting for first baseline"), style = MaterialTheme.typography.bodySmall)
                                Text("Not a broker-certified daily-loss ledger. Equity changes may include deposits, withdrawals, floating P/L and charges. No order control; execution remains disabled.", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                item {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Risk profile • Saved per account", fontWeight = FontWeight.Bold)
                            Text("No risk values are pre-approved. Each account owner must choose and save their own per-trade risk and daily-loss limit. New accounts start with blank fields; saving is configuration only and never enables trading.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            OutlinedTextField(riskPercent, { riskPercent = it }, label = { Text("Risk per trade (%) • 0.01–100") }, singleLine = true)
                            OutlinedTextField(dailyLimit, { dailyLimit = it }, label = { Text("Daily loss limit (%) • 0.01–100") }, singleLine = true)
                            OutlinedTextField(maxPositions, { maxPositions = it }, label = { Text("Maximum open positions • 1–3") }, singleLine = true)
                            Text("Combined open-risk safety cap remains 5%; a higher per-trade setting cannot bypass this cap.", style = MaterialTheme.typography.bodySmall)
                            Button(onClick = {
                                val risk = riskPercent.toDoubleOrNull(); val daily = dailyLimit.toDoubleOrNull(); val max = maxPositions.toIntOrNull()
                                if (risk == null || daily == null || max == null) { message = "Valid numeric risk settings enter karo."; return@Button }
                                if (risk !in 0.01..100.0 || daily !in 0.01..100.0 || max !in 1..3) {
                                    message = "Risk per trade aur daily loss 0.01–100% ke beech rakho; maximum open positions 1–3 honi chahiye."
                                    return@Button
                                }
                                val accountAtSave = selectedId
                                runTask { api ->
                                    api.saveRisk(accountAtSave, risk, daily, max)
                                    val updatedRisk = api.risk(accountAtSave)
                                    postForCurrentOwner {
                                        if (selectedId == accountAtSave) {
                                            riskPercent = updatedRisk.optString("riskPercent", risk.toString())
                                            dailyLimit = updatedRisk.optString("dailyLossLimitPercent", daily.toString())
                                            maxPositions = updatedRisk.optString("maxOpenPositions", max.toString())
                                            riskProfileVersion = updatedRisk.optInt("profileVersion", 0)
                                            riskProfileConfirmed = updatedRisk.optBoolean("confirmed", false)
                                            riskProfileConfirmedAt = updatedRisk.optString("confirmedAt", "")
                                            loading = false
                                            message = "Settings saved. Owner confirmation is now required; trading remains disabled."
                                        } else loading = false
                                    }
                                }
                            }, enabled = !loading) { Text("Save risk profile") }
                            Text(if (riskProfileConfirmed) "Owner confirmed • " + riskProfileConfirmedAt else "Status: NOT CONFIRMED • Profile version " + riskProfileVersion, color = if (riskProfileConfirmed) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            if (!riskProfileConfirmed && riskProfileVersion > 1) {
                                Text("Confirm tabhi karo jab upar dikh rahi teeno settings tumne khud check kar li hon. Ye sirf owner acknowledgement record karta hai; trading ya orders enable nahi karta.", style = MaterialTheme.typography.bodySmall)
                                Button(onClick = {
                                    val accountAtConfirm = selectedId
                                    val versionAtConfirm = riskProfileVersion
                                    runTask { api ->
                                        val confirmed = api.confirmRisk(accountAtConfirm, versionAtConfirm)
                                        postForCurrentOwner {
                                            if (selectedId == accountAtConfirm) {
                                                riskProfileVersion = confirmed.optInt("profileVersion", versionAtConfirm)
                                                riskProfileConfirmed = confirmed.optBoolean("confirmed", false)
                                                riskProfileConfirmedAt = confirmed.optString("confirmedAt", "")
                                                loading = false
                                                message = if (riskProfileConfirmed) "Owner confirmation recorded for this exact version. Trading remains disabled." else "Confirmation not verified. Refresh the profile."
                                            } else loading = false
                                        }
                                    }
                                }, enabled = !loading && selectedId.isNotBlank()) { Text("I reviewed these settings — confirm ownership") }
                            }
                            Text("Risk settings abhi configuration only hain. Ye EA ko live orders place karne ki permission nahi deti.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                item {
                    Card {
                        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("MT5 connection location", fontWeight = FontWeight.Bold)
                            Text("Choose where the Windows MT5 Desktop terminal and monitoring EA will run. The Android app is the monitor; it does not run the EA itself.", style = MaterialTheme.typography.bodySmall)
                            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                                RadioButton(selected = connectionMode == "VPS", onClick = { connectionMode = "VPS" }, enabled = !loading)
                                Text("Windows VPS", modifier = Modifier.weight(1f))
                                RadioButton(selected = connectionMode == "PC", onClick = { connectionMode = "PC" }, enabled = !loading)
                                Text("Personal Windows PC", modifier = Modifier.weight(1f))
                            }
                            Text(if (connectionMode == "VPS") "MT5 Desktop + EA VPS par run honge; phone se remote desktop ya dashboard use karo." else "MT5 Desktop + EA tumhare Windows PC par run honge; PC ON aur internet connected rehna chahiye.", style = MaterialTheme.typography.bodySmall)
                            Text("MT5 device pairing", fontWeight = FontWeight.Bold)
                            Button(onClick = {
                                val accountAtPair = selectedId
                                val selectedMode = connectionMode
                                runTask { api ->
                                    val result = api.pair(accountAtPair, if (selectedMode == "VPS") "Windows VPS • Exness MT5 terminal" else "Personal Windows PC • Exness MT5 terminal")
                                    postForCurrentOwner {
                                        if (selectedId == accountAtPair) {
                                            pairingCode = result.optString("pairingCode")
                                            message = "Pairing code created. Expires in 5 minutes."
                                        }
                                        loading = false
                                    }
                                }
                            }, enabled = !loading) { Text("Generate one-time pairing code") }
                            if (pairingCode.isNotBlank()) Text("Pairing code: $pairingCode", style = MaterialTheme.typography.titleLarge)
                            Text("Code 5 minutes mein expire hoga. MT5 demo monitor mein hi use karein.", style = MaterialTheme.typography.bodySmall)
                            devices.forEach { device ->
                                val deviceId = device.optString("id")
                                val deviceStatus = device.optString("status")
                                val lastHeartbeat = device.optString("last_heartbeat_at").takeIf { it.isNotBlank() }
                                val heartbeatFresh = isTradingHeartbeatFresh(lastHeartbeat, System.currentTimeMillis())
                                val displayStatus = when {
                                    deviceStatus == "revoked" -> "REVOKED"
                                    deviceStatus == "pending" -> "WAITING FOR PAIRING"
                                    deviceStatus == "active" && heartbeatFresh -> "ACTIVE • HEARTBEAT FRESH"
                                    deviceStatus == "active" -> "STALE / OFFLINE • DO NOT TRUST AS CONNECTED"
                                    else -> deviceStatus.uppercase()
                                }
                                Text(device.optString("device_label") + " • " + displayStatus + " • " + (lastHeartbeat ?: "No heartbeat"), style = MaterialTheme.typography.bodySmall,
                                    color = if (deviceStatus == "active" && !heartbeatFresh) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
                                if (device.optString("status") != "revoked") {
                                    OutlinedButton(onClick = {
                                        val accountAtRevoke = selectedId
                                        runTask { api ->
                                            api.revokeDevice(accountAtRevoke, deviceId)
                                            val refreshed = api.devices(accountAtRevoke)
                                            postForCurrentOwner {
                                                if (selectedId == accountAtRevoke) {
                                                    devices = (0 until refreshed.length()).mapNotNull { refreshed.optJSONObject(it) }
                                                    message = "MT5 device revoked. Its heartbeat token is now invalid."
                                                }
                                                loading = false
                                            }
                                        }
                                    }, enabled = !loading) { Text("Revoke this MT5 device") }
                                }
                            }
                        }
                    }
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text("Safety status: MONITORING ONLY", fontWeight = FontWeight.Bold)
                    Text("No BUY/SELL, no order placement, no auto-trading, no ON/OFF execution switch. Real-account activation and execution remain locked.", color = MaterialTheme.colorScheme.onErrorContainer)
                }
            }
        }
    }
}
