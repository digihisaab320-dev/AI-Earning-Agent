package com.myearning.ai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
fun AutonomousStudioScreen(studio: String, back: () -> Unit, openApprovals: () -> Unit) {
    val book = studio == "Book Publishing Studio"
    val product = studio == "Digital Product Studio"
    val workflow = when {
        book -> listOf("Demand research" to "Search demand, reader problems, competitor gaps and source quality", "Book creation" to "Original manuscript, chapters, examples, references and cover brief", "Quality review" to "Fact-checking, originality checks, proofreading and formatting", "Approval package" to "Complete preview, metadata and publishing checklist")
        product -> listOf("Customer research" to "Find a real problem and verify demand and competing solutions", "Product creation" to "Build complete templates, guides, workbooks or useful downloadable files", "Quality review" to "Test every file, verify instructions, originality and usability", "Approval package" to "Finished files, preview images, listing copy and pricing research")
        else -> listOf("Trend research" to "Select one relevant topic using current evidence and channel fit", "Short creation" to "Original 40-second English script, visuals, narration and captions", "Quality review" to "Fact-check, copyright review, pacing and audio/visual checks", "Approval package" to "Playable video preview, title, description and source notes")
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            TextButton(onClick = back) { Icon(Icons.Default.ArrowBack, null); Text("  All studios") }
            Text(studio, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Autonomous workflow • You review the finished result", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text("Agent engine not connected yet", fontWeight = FontWeight.Bold)
                    Text("This studio is being changed from manual forms to an agent-led workflow. No research or content has been generated yet. The run button will become available after secure AI and research services are connected.", style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        item { Text("What the agent will do automatically", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold) }
        workflow.forEachIndexed { index, stage ->
            item {
                Card {
                    Row(Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.primaryContainer) {
                            Text(index.plus(1).toString(), Modifier.padding(horizontal = 12.dp, vertical = 8.dp), fontWeight = FontWeight.Bold)
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(stage.first, fontWeight = FontWeight.SemiBold)
                            Text(stage.second, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
        item {
            Text("Connection checklist", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            ReadinessRow("Secure AI generation service", "Not connected", false)
            ReadinessRow("Permitted research/search sources", "Not connected", false)
            if (!book && !product) ReadinessRow("Video, voice and caption production", "Not connected", false)
            ReadinessRow("Approval Center", "Local review queue available", true)
            ReadinessRow("Publishing account", "Not connected • approval required", false)
        }
        item {
            Button(onClick = openApprovals, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Default.VerifiedUser, null)
                Spacer(Modifier.width(8.dp))
                Text("Open Approval Center")
            }
        }
        item {
            Text("Important: this is the workflow blueprint, not a running AI agent. It will not pretend to research, create files or upload content until those integrations pass real tests. The \$0 budget limit remains in force; any paid requirement stays disabled unless you approve it.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun ReadinessRow(label: String, status: String, ready: Boolean) {
    ListItem(
        headlineContent = { Text(label, fontWeight = FontWeight.Medium) },
        supportingContent = { Text(status, style = MaterialTheme.typography.bodySmall) },
        leadingContent = {
            Icon(if (ready) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked, null,
                tint = if (ready) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    )
}
