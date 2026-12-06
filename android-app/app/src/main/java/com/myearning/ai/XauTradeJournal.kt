package com.myearning.ai

import android.content.Context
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

private fun tradingPrefs(context: Context) =
    context.getSharedPreferences("myearning", Context.MODE_PRIVATE)

private data class JournalTrade(
    val id: String,
    val side: String,
    val entry: Double,
    val stop: Double,
    val target: Double,
    val outcome: String,
    val notes: String
)

@Composable
fun XauTradeJournal() {
    val context = LocalContext.current
    var refresh by remember { mutableIntStateOf(0) }
    var side by remember { mutableStateOf("BUY") }
    var entry by remember { mutableStateOf("") }
    var stop by remember { mutableStateOf("") }
    var target by remember { mutableStateOf("") }
    var notes by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var outcome by remember { mutableStateOf("Open") }

    val trades = remember(refresh) {
        try {
            val array = JSONArray(tradingPrefs(context).getString("xau_trade_journal", "[]") ?: "[]")
            (0 until array.length()).map { i ->
                val o = array.getJSONObject(i)
                JournalTrade(o.optString("id"), o.optString("side"), o.optDouble("entry"),
                    o.optDouble("stop"), o.optDouble("target"), o.optString("outcome"), o.optString("notes"))
            }.reversed()
        } catch (_: Exception) { emptyList() }
    }

    val e = entry.toDoubleOrNull()
    val s = stop.toDoubleOrNull()
    val t = target.toDoubleOrNull()
    val directionValid = e != null && s != null && t != null && e > 0 && s > 0 && t > 0 &&
        if (side == "BUY") s < e && t > e else t < e && s > e
    val rr = if (directionValid) kotlin.math.abs(t!! - e!!) / kotlin.math.abs(e!! - s!!) else null

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("XAUUSD Trade Journal", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text("Record your own Exness MT5 trades. This journal does not generate signals or place orders.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        Card {
            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("New trade record", fontWeight = FontWeight.SemiBold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = side == "BUY", onClick = { side = "BUY" }, label = { Text("BUY") })
                    FilterChip(selected = side == "SELL", onClick = { side = "SELL" }, label = { Text("SELL") })
                }
                OutlinedTextField(entry, { entry = it }, Modifier.fillMaxWidth(), label = { Text("Entry price") }, singleLine = true)
                OutlinedTextField(stop, { stop = it }, Modifier.fillMaxWidth(), label = { Text("Stop-loss price") }, singleLine = true)
                OutlinedTextField(target, { target = it }, Modifier.fillMaxWidth(), label = { Text("Take-profit price") }, singleLine = true)
                if (rr != null) Text("Planned risk/reward: 1 : %.2f".format(rr), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                else Text("Enter valid prices in the correct BUY/SELL order to calculate risk/reward.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                Text("Trade outcome")
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("Open", "Win", "Loss", "Breakeven", "Cancelled").forEach { value ->
                        FilterChip(selected = outcome == value, onClick = { outcome = value }, label = { Text(value) })
                    }
                }
                OutlinedTextField(notes, { notes = it }, Modifier.fillMaxWidth(), label = { Text("Reason, execution notes, result") }, minLines = 2)
                Button(onClick = {
                    val array = JSONArray(tradingPrefs(context).getString("xau_trade_journal", "[]") ?: "[]")
                    array.put(JSONObject().put("id", System.currentTimeMillis().toString())
                        .put("side", side).put("entry", e).put("stop", s).put("target", t)
                        .put("outcome", outcome).put("notes", notes.trim()))
                    tradingPrefs(context).edit().putString("xau_trade_journal", array.toString()).apply()
                    entry = ""; stop = ""; target = ""; notes = ""; outcome = "Open"
                    message = "Trade saved locally."; refresh++
                }, enabled = directionValid, modifier = Modifier.fillMaxWidth()) { Text("Save trade record") }
                if (message.isNotBlank()) Text(message, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
            }
        }
        Text("Saved trades (${trades.size})", fontWeight = FontWeight.SemiBold)
        if (trades.isEmpty()) Text("No trades recorded yet.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        trades.forEach { trade ->
            Card {
                Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("${trade.side} XAUUSD • ${trade.outcome}", fontWeight = FontWeight.Bold)
                    Text("Entry ${trade.entry}  |  SL ${trade.stop}  |  TP ${trade.target}", style = MaterialTheme.typography.bodySmall)
                    if (trade.notes.isNotBlank()) Text(trade.notes, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
