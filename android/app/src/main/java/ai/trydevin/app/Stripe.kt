package ai.trydevin.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonElement
import java.text.NumberFormat
import java.util.Locale

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CodeLibrary() {
    val nav = LocalNavigation.current
    var filter by rememberSaveable { mutableStateOf("all") }
    Heading("Code library", "Stripe promo codes")
    Text("Generate standalone blocks, track their status, and attach saved codes to events.")
    Button({ nav.open(Route(Screen.NewBatch)) }) { Text("Generate codes") }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((id, label) in listOf("all" to "All", "available" to "Available", "assigned" to "Assigned", "attention" to "Needs attention")) {
            Choice(label, filter == id) { filter = id }
        }
    }
    Paged("stripeBatches:history", args("filter" to filter), "No code batches match this filter.") { batch ->
        key(batch.text("_id")) { BatchCard(batch) }
    }
}

@Composable
internal fun EventBatches(id: String) {
    val nav = LocalNavigation.current
    var retry by remember { mutableStateOf(0) }
    val state by query("stripeBatches:list", args("eventId" to id), retry = retry)
    Heading("Stripe code batches")
    Button({ nav.open(Route(Screen.NewBatch, id)) }) { Text("Generate event codes") }
    OutlinedButton({ nav.open(Route(Screen.CodeLibrary)) }) { Text("Browse saved batches") }
    QueryContent(state, { retry++ }) { rows ->
        if (rows.items().isEmpty()) Text("No Stripe batches for this event.")
        rows.items().forEach { key(it.text("_id")) { BatchCard(it) } }
    }
}

@Composable
private fun BatchCard(batch: JsonElement) {
    val nav = LocalNavigation.current
    Panel {
        BatchSummary(batch)
        OutlinedButton({ nav.open(Route(Screen.Batch, batch.text("_id"))) }) { Text("View batch") }
    }
}

@Composable
private fun BatchSummary(batch: JsonElement) {
    val money = NumberFormat.getCurrencyInstance(Locale.US).format(batch.count("amountCents") / 100.0)
    Text(batch.text("name"), style = MaterialTheme.typography.titleMedium)
    Text("${batch.count("generatedCount")} of ${batch.count("quantity")} codes · $money each")
    val mode = if (batch.flag("live")) "Live" else "Test"
    val status = batch.text("status").replaceFirstChar(Char::uppercase)
    val assignment = if (batch.field("eventId").exists()) "Assigned" else "Standalone"
    Text("$mode · $status · $assignment")
    if (batch.count("redemptionsPerCode") > 1) Text("Two redemptions per code")
    if (batch.count("durationMonths") > 1) Text("${batch.count("durationMonths")} months")
    batch.number("expiresAt")?.let { Text("Expires ${date(it)}") }
}

@Composable
internal fun NewBatch(eventId: String?) {
    val backend = LocalBackend.current
    val nav = LocalNavigation.current
    val draft = remember { StripeDraft() }
    var retry by remember { mutableStateOf(0) }
    var type by rememberSaveable { mutableStateOf("") }
    val configuration by query("stripeBatches:configuration", retry = retry)
    val gate by query("admins:canManageEvent", args("eventId" to eventId), enabled = eventId != null, retry = retry)
    Heading("Generate Stripe codes")
    Text(if (eventId == null) "Create and save a standalone code block. You can attach it to an event later." else "Generate a code block for this event.")
    if (eventId == null || gate.value.flag("allowed")) {
        StripeFields(draft, configuration, retry = { retry++ })
        if (eventId != null) Field("Event code block name", type, { type = it })
        Operation("Generate codes", configuration.value.flag("configured"),
            confirmation = "Create a new batch in live Stripe?".takeIf { configuration.value.flag("live") }) {
            val batch = backend.mutate("stripeBatches:create", draft.payload(configuration.value) +
                args("eventId" to eventId, "codeType" to type.trim().ifBlank { null })).asText()
            require(batch.isNotBlank()) { "Couldn’t find the new batch." }
            nav.open(Route(Screen.Batch, batch))
        }
    } else QueryContent(gate, { retry++ }) { Text("This event isn’t available.") }
}

@Composable
internal fun BatchDetails(batchId: String) {
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    val state by query("stripeBatches:get", args("batchId" to batchId), retry = retry)
    QueryContent(state, { retry++ }) { batch ->
        if (!batch.exists()) {
            Heading("Batch not found")
            return@QueryContent
        }
        Panel {
            BatchSummary(batch)
            if (batch.text("eventName").isNotBlank()) Text("Event: ${batch.text("eventName")}")
            if (batch.text("couponId").isNotBlank()) Text("Stripe coupon: ${batch.text("couponId")}")
            if (batch.text("error").isNotBlank()) Text(batch.text("error"), color = MaterialTheme.colorScheme.error)
            if (batch.flag("canRetry")) {
                Operation("Resume Stripe batch", confirmation = "Resume this batch in ${if (batch.flag("live")) "live" else "test"} Stripe?") {
                    backend.mutate("stripeBatches:retry", args("batchId" to batchId, "confirmLive" to batch.flag("live")))
                }
            }
        }
        val codes = batch.items("codes").map { it.text("code").ifBlank { it.asText() } }.filter(String::isNotBlank)
        if (codes.isNotEmpty()) {
            CopyButton("Copy all codes", codes.joinToString("\n"), sensitive = true)
            ExportCsv("stripe-codes.csv", "Export codes", listOf(listOf("code")) + codes.map { listOf(it) })
        }
        if (batch.text("status") == "complete" && !batch.field("eventId").exists() && !batch.flag("expired")) AttachBatch(batchId)
    }
}

@Composable
private fun AttachBatch(batchId: String) {
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    val events by query("events:listManaged", retry = retry)
    var eventId by rememberSaveable { mutableStateOf("") }
    var search by rememberSaveable { mutableStateOf("") }
    var type by rememberSaveable { mutableStateOf("") }
    Panel {
        Text("Attach to an event", style = MaterialTheme.typography.titleMedium)
        Field("Find an event", search, { search = it })
        QueryContent(events, { retry++ }) { data ->
            val rows = data.items().filterNot { it.flag("archived") }
            rows.firstOrNull { it.text("_id") == eventId }?.let { Text("Selected: ${it.text("name")}") }
            rows.filter { it.text("name").contains(search.trim(), ignoreCase = true) }.take(12).forEach { event ->
                Choice(event.text("name"), eventId == event.text("_id")) { eventId = event.text("_id") }
            }
        }
        Field("Code block name (optional)", type, { type = it })
        Operation("Attach batch", eventId.isNotBlank(), confirmation = "Assign these codes to the selected event?") {
            backend.mutate("stripeBatches:attach", args("batchId" to batchId, "eventId" to eventId, "codeType" to type.trim().ifBlank { null }))
        }
    }
}

@Composable
internal fun BatchPicker(selected: String, setBatch: (String) -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    OutlinedButton({ expanded = !expanded }) { Text(if (expanded) "Hide saved batches" else if (selected.isBlank()) "Choose saved batch" else "Change saved batch") }
    if (expanded) Paged("stripeBatches:history", args("filter" to "available"), "No available batches.") { batch ->
        val id = batch.text("_id")
        Choice("${batch.text("name")} · ${batch.count("quantity")} codes", id == selected) { setBatch(id) }
    }
}
