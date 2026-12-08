package com.myearning.ai

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

private data class RemoteSalesEntry(
    val id: String,
    val type: String,
    val amountMinor: Long,
    val currency: String,
    val channel: String,
    val occurredAt: String,
    val note: String
)

@Composable
fun SalesFinanceScreen(openConnection: () -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val api = remember { AgentApiClient(store) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    val main = remember { Handler(Looper.getMainLooper()) }
    var connected by remember { mutableStateOf(store.isConfigured()) }
    var loading by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var refresh by remember { mutableIntStateOf(0) }
    var entries by remember { mutableStateOf(emptyList<RemoteSalesEntry>()) }
    var totals by remember { mutableStateOf(emptyList<JSONObject>()) }
    var entryType by remember { mutableStateOf("sale") }
    var amount by remember { mutableStateOf("") }
    var currency by remember { mutableStateOf("USD") }
    var channel by remember { mutableStateOf("Manual") }
    var note by remember { mutableStateOf("") }

    DisposableEffect(Unit) { onDispose { executor.shutdownNow() } }

    fun loadLedger() {
        if (!store.isConfigured()) { connected = false; return }
        loading = true
        error = ""
        executor.execute {
            try {
                val response = api.salesLedger()
                val array = response.optJSONArray("entries") ?: JSONArray()
                val parsed = (0 until array.length()).map { index ->
                    val row = array.getJSONObject(index)
                    RemoteSalesEntry(
                        id = row.optString("id"),
                        type = row.optString("entryType"),
                        amountMinor = row.optLong("amountMinor"),
                        currency = row.optString("currency"),
                        channel = row.optString("channel"),
                        occurredAt = row.optString("occurredAt"),
                        note = row.optString("note")
                    )
                }
                val totalArray = response.optJSONArray("totals") ?: JSONArray()
                val parsedTotals = (0 until totalArray.length()).map { totalArray.getJSONObject(it) }
                main.post {
                    entries = parsed
                    totals = parsedTotals
                    connected = true
                    loading = false
                    message = response.optString("note", "Actual transactions synced to your private account.")
                }
            } catch (e: Exception) {
                main.post {
                    loading = false
                    connected = store.isConfigured()
                    error = e.message ?: "Could not load your account sales ledger."
                }
            }
        }
    }

    fun saveEntry() {
        val minor = try {
            BigDecimal(amount.trim()).movePointRight(2).setScale(0, RoundingMode.HALF_UP).longValueExact()
        } catch (_: Exception) { 0L }
        val code = currency.trim().uppercase(Locale.US)
        val source = channel.trim().ifBlank { "Manual" }
        if (minor < 1 || !code.matches(Regex("[A-Z]{3}"))) {
            error = "Enter a valid amount and a three-letter currency code."
            return
        }
        saving = true
        error = ""
        executor.execute {
            try {
                val date = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
                val result = api.recordSalesEntry(entryType, minor, code, source, date, note.trim())
                val response = api.salesLedger()
                val array = response.optJSONArray("entries") ?: JSONArray()
                val parsed = (0 until array.length()).map { index ->
                    val row = array.getJSONObject(index)
                    RemoteSalesEntry(row.optString("id"), row.optString("entryType"), row.optLong("amountMinor"),
                        row.optString("currency"), row.optString("channel"), row.optString("occurredAt"), row.optString("note"))
                }
                val totalArray = response.optJSONArray("totals") ?: JSONArray()
                val parsedTotals = (0 until totalArray.length()).map { totalArray.getJSONObject(it) }
                main.post {
                    entries = parsed
                    totals = parsedTotals
                    saving = false
                    amount = ""
                    note = ""
                    message = if (result.optBoolean("created")) "Actual transaction saved securely to your account."
                        else "This imported transaction already exists; duplicate was ignored."
                }
            } catch (e: Exception) {
                main.post { saving = false; error = e.message ?: "Could not save transaction." }
            }
        }
    }

    LaunchedEffect(refresh, connected) { if (connected) loadLedger() }

    fun money(minor: Long, code: String): String =
        String.format(Locale.US, "%.2f %s", minor / 100.0, code)

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text("Sales & Finance", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Account-synced actuals only. Estimates and expected earnings are never counted as sales.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (!connected) {
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Connect your private agent account", fontWeight = FontWeight.Bold)
                        Text("Sign in to sync transactions securely across your devices.")
                        Button(onClick = openConnection, modifier = Modifier.fillMaxWidth()) { Text("Open Agent Connection") }
                    }
                }
            }
        } else {
            item {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("Actual account totals", fontWeight = FontWeight.Bold)
                    TextButton(enabled = !loading, onClick = { refresh++ }) { Text(if (loading) "Loading…" else "Refresh") }
                }
                if (totals.isEmpty()) Text("No actual sales or costs recorded yet.")
                totals.forEach { total ->
                    Card {
                        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(total.optString("currency"), fontWeight = FontWeight.Bold)
                            Text("Sales: ${money(total.optLong("salesMinor"), total.optString("currency"))}")
                            Text("Refunds: ${money(total.optLong("refundsMinor"), total.optString("currency"))}")
                            Text("Fees: ${money(total.optLong("feesMinor"), total.optString("currency"))}")
                            Text("Expenses: ${money(total.optLong("expensesMinor"), total.optString("currency"))}")
                            Text("Net actual: ${money(total.optLong("netMinor"), total.optString("currency"))}",
                                fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
            item {
                Card {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        Text("Record a confirmed transaction", fontWeight = FontWeight.Bold)
                        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf("sale", "refund", "fee", "expense").forEach { type ->
                                FilterChip(selected = entryType == type, onClick = { entryType = type },
                                    label = { Text(type.replaceFirstChar { it.uppercase() }) })
                            }
                        }
                        OutlinedTextField(amount, { amount = it }, Modifier.fillMaxWidth(),
                            label = { Text("Amount (two decimal places)") }, singleLine = true)
                        OutlinedTextField(currency, { currency = it.take(3).uppercase(Locale.US) }, Modifier.fillMaxWidth(),
                            label = { Text("Currency code (e.g. USD, SAR, INR)") }, singleLine = true)
                        OutlinedTextField(channel, { channel = it }, Modifier.fillMaxWidth(),
                            label = { Text("Platform / channel") }, singleLine = true)
                        OutlinedTextField(note, { note = it }, Modifier.fillMaxWidth(),
                            label = { Text("Order or transaction note (optional)") }, minLines = 2)
                        Button(enabled = !saving && !loading, onClick = { saveEntry() }, modifier = Modifier.fillMaxWidth()) {
                            Text(if (saving) "Saving…" else "Save actual transaction")
                        }
                        Text("Use only amounts confirmed in your real marketplace or payment statement. All amounts are entered as positive values; refunds, fees and expenses reduce net.",
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            item { Text("Recent transactions", fontWeight = FontWeight.Bold) }
            if (entries.isEmpty()) item { Text("No transactions recorded yet.") }
            items(entries, key = { it.id }) { entry ->
                Card {
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(entry.type.replaceFirstChar { it.uppercase() }, fontWeight = FontWeight.SemiBold)
                            Text("${entry.channel} • ${entry.occurredAt}", style = MaterialTheme.typography.bodySmall)
                            if (entry.note.isNotBlank()) Text(entry.note, style = MaterialTheme.typography.bodySmall)
                        }
                        Text(money(entry.amountMinor, entry.currency), fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
        if (message.isNotBlank()) item { Text(message, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall) }
        if (error.isNotBlank()) item { Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    }
}
