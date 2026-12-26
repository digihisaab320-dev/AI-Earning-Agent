package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.Executors

@Composable
fun TradingAssistantScreen(back: () -> Unit, openConnection: () -> Unit, openExnessStudio: () -> Unit) {
    val context = LocalContext.current
    val store = remember { AgentConnectionStore(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    var loading by remember { mutableStateOf(false) }
    var market by remember { mutableStateOf<JSONObject?>(null) }
    var personalMarket by remember { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf("") }

    fun refreshMarket() {
        if (!store.isConfigured()) {
            error = "Sign in to your private agent account to load the market feed."
            return
        }
        loading = true
        error = ""
        executor.execute {
            try {
                val client = AgentApiClient(store)
                val result = client.tradingMarket()
                val personalResult = try {
                    client.personalTradingMarket()
                } catch (personalException: Exception) {
                    JSONObject().put("available", false).put("signal", "NO_TRADE").put(
                        "signalReason",
                        if (personalException.message?.contains("PERSONAL_MARKET_NOT_ENABLED_FOR_ACCOUNT") == true)
                            "Personal Twelve Data access is not enabled for this account yet."
                        else "Personal Twelve Data feed is not configured or temporarily unavailable."
                    )
                }
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    market = result
                    personalMarket = personalResult
                    loading = false
                }
            } catch (e: Exception) {
                android.os.Handler(android.os.Looper.getMainLooper()).post {
                    error = e.message ?: "Market data could not be loaded."
                    loading = false
                }
            }
        }
    }

    DisposableEffect(Unit) { onDispose { executor.shutdownNow() } }
    LaunchedEffect(Unit) { if (store.isConfigured()) refreshMarket() }

    val available = market?.optBoolean("available") == true
    val personalAvailable = personalMarket?.optBoolean("available") == true
    val personalBars = personalMarket?.optJSONArray("bars")
    val latestPersonalBar = personalBars?.let { it.optJSONObject((it.length() - 1).coerceAtLeast(0)) }
    val tokyoResearch = remember(personalBars) {
        evaluateTokyoCandidateB(parseTokyoM5Bars(personalBars), System.currentTimeMillis())
    }
    val intraday = market?.optJSONObject("intraday")
    val coverageHours = (intraday?.optLong("coverageSeconds") ?: 0L) / 3600.0

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            TextButton(onClick = back) {
                Icon(Icons.Default.ArrowBack, null)
                Text("  All studios")
            }
            Text("XAUUSD Trading Assistant", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Exness MT5 • Read-only market context • Manual execution only", color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedButton(onClick = openExnessStudio, modifier = Modifier.fillMaxWidth()) { Text("Open separate Exness Trading Studio") }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Indicative XAU/USD market feed", fontWeight = FontWeight.Bold)
                    if (available) {
                        Text(
                            String.format(Locale.US, "$%,.2f USD / troy ounce", market?.optDouble("spotUsdPerTroyOunce") ?: 0.0),
                            style = MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Bold
                        )
                        Text("Quote time: " + market?.optString("quoteAsOf", "Unavailable"), style = MaterialTheme.typography.bodySmall)
                        Text("Source: XAUS • Age: " + market?.optInt("spotAgeSeconds", -1) + " seconds", style = MaterialTheme.typography.bodySmall)
                        Text(
                            if (intraday?.optBoolean("available") == true)
                                "Intraday history (~2-minute samples): " + intraday.optInt("count") + " samples • " + String.format(Locale.US, "%.1f hours coverage", coverageHours)
                            else "Intraday history is not sufficiently fresh or complete for timeframe analysis.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    } else {
                        Text(
                            if (market == null) "Connect your account and refresh to request a fresh quote."
                            else market?.optString("signalReason", "No validated market quote is available.") ?: "No validated market quote is available.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Button(
                        onClick = { refreshMarket() },
                        enabled = !loading && store.isConfigured(),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Icon(Icons.Default.Refresh, null)
                        Text(if (loading) " Refreshing…" else " Refresh market data")
                    }
                    if (!store.isConfigured()) {
                        OutlinedButton(onClick = openConnection, modifier = Modifier.fillMaxWidth()) {
                            Text("Open account connection")
                        }
                    }
                    if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Personal Twelve Data • XAU/USD M5", fontWeight = FontWeight.Bold)
                    if (personalAvailable && latestPersonalBar != null) {
                        Text("Latest completed candle close: " + String.format(Locale.US, "$%,.2f", latestPersonalBar.optDouble("close")))
                        Text(
                            "O " + String.format(Locale.US, "%.2f", latestPersonalBar.optDouble("open")) +
                                " • H " + String.format(Locale.US, "%.2f", latestPersonalBar.optDouble("high")) +
                                " • L " + String.format(Locale.US, "%.2f", latestPersonalBar.optDouble("low")) +
                                " • C " + String.format(Locale.US, "%.2f", latestPersonalBar.optDouble("close")),
                            style = MaterialTheme.typography.bodySmall
                        )
                        Text(
                            "Completed candles: " + personalMarket?.optInt("count", 0) +
                                " • Last close: " + personalMarket?.optString("latestCandleCloseTime", "Unavailable"),
                            style = MaterialTheme.typography.bodySmall
                        )
                    } else {
                        Text(
                            personalMarket?.optString("signalReason")
                                ?: "Personal Twelve Data feed will appear here after the owner-only Worker secret and account access are configured.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    Text(
                        "Personal third-party OHLC only • Not Exness broker data • Not a tradable quote • BUY/SELL disabled",
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Tokyo M5 Candidate B • research only", fontWeight = FontWeight.Bold)
                    Text("KSA 02:30–03:30 • M5 close breakout • minimum range $4.00 • skip Wednesday/Friday • max 1 trade/day • opposite-boundary SL • 1:2 RR", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (personalAvailable) {
                        Text("Research status: " + tokyoResearch.status)
                        if (tokyoResearch.rangeHigh != null && tokyoResearch.rangeLow != null) {
                            Text(
                                "Range high: " + String.format(Locale.US, "%.2f", tokyoResearch.rangeHigh) +
                                    " • Range low: " + String.format(Locale.US, "%.2f", tokyoResearch.rangeLow) +
                                    " • Width: " + String.format(Locale.US, "%.2f", tokyoResearch.rangeWidthUsd ?: 0.0),
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        tokyoResearch.candidate?.let { candidate ->
                            Text(
                                "Historical-only " + candidate.direction +
                                    " candidate • Entry " + String.format(Locale.US, "%.2f", candidate.entry) +
                                    " • SL " + String.format(Locale.US, "%.2f", candidate.stopLoss) +
                                    " • TP " + String.format(Locale.US, "%.2f", candidate.takeProfit),
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        Text(tokyoResearch.reason, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                    } else {
                        Text(
                            personalMarket?.optString("signalReason")
                                ?: "Personal Twelve Data feed is not configured for this account yet.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    Text(
                        "Research only: completed Twelve Data candles cannot provide a timely next-bar entry or verified Exness bid/ask. This section never sends BUY/SELL or notifications.",
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Dual-style strategy engine", fontWeight = FontWeight.Bold)
                    Text("Scalping: H1 trend + M15 context + M5 trigger. Intraday: H4/H1 trend + M15 trigger.")
                    Text("Indicators: EMA 20/50/200, session VWAP, RSI 14, ATR 14, ADX 14, price action and market structure.")
                    Text("Only the best qualifying setup is selected. Minimum score 80/100 and target risk/reward 1:2. Weekly 4 setups is an aspiration, never a forced quota.")
                    val readiness = market?.optJSONObject("strategyReadiness")
                    Text(
                        readiness?.optString("reason")
                            ?: "Live signals remain locked until verified broker OHLCV with real volume, fresh bid/ask and a current USD news check are available.",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall
                    )
                    Text("VWAP is not calculated from the current indicative XAUS sample feed because it does not provide verified traded volume.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("NO TRADE", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onErrorContainer)
                    Text(
                        market?.optString("signalReason")
                            ?: "No BUY/SELL setup is issued. The feed is indicative only; Exness bid/ask, spread, a validated strategy and realistic backtesting are required first.",
                        color = MaterialTheme.colorScheme.onErrorContainer
                    )
                }
            }
        }
        item {
            Text("Timeframe and execution rules", fontWeight = FontWeight.Bold)
            Text("XAUS intraday points are sampled observations, not broker-grade OHLC candles. Do not treat derived H4/H1/M15/M5 levels as exact trade prices. Cross-check the live Exness MT5 quote and spread independently.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Text("Risk protection", fontWeight = FontWeight.Bold)
            Text("No broker login, MT5 order placement, modification or closure. This screen never executes a trade. A missing or stale quote always means NO TRADE.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item { XauTradeJournal() }
    }
}
