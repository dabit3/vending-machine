package ai.trydevin.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonElement
import java.math.RoundingMode
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

internal class FormState(initial: Map<String, String> = emptyMap()) {
    private val values = mutableStateMapOf<String, String>().apply { putAll(initial) }
    operator fun get(key: String) = values[key].orEmpty()
    operator fun set(key: String, value: String) { values[key] = value }
}

@Composable
internal fun FormState.Input(key: String, label: String, multiline: Boolean = false) =
    Field(label, this[key], { this[key] = it }, multiline)

@Composable
internal fun Toggle(text: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).toggleable(checked, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
        Checkbox(checked, onCheckedChange = null)
        Text(text)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun EventForm(event: JsonElement?) {
    val nav = LocalNavigation.current
    val backend = LocalBackend.current
    val editing = event.exists()
    val id = event.text("_id")
    val settings = remember(id) {
        FormState(
            listOf("name", "slug", "description", "adminNote", "eventDate", "eventEndDate", "claimInstructions",
                "identity", "signInMessage", "claimMessage", "contactEmail", "claimMode").associateWith { event.text(it) } +
                mapOf("allowedDomains" to event.items("allowedDomains").joinToString { it.asText() }),
        )
    }
    var dynamic by remember(id) { mutableStateOf(event.flag("dynamic")) }
    var countDuplicates by remember(id) { mutableStateOf(event.flag("countDuplicateEntries")) }
    var createdId by remember { mutableStateOf<String?>(null) }
    var participants by remember { mutableStateOf("") }
    var organizerEmails by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf("") }
    var blocks by remember { mutableStateOf(0) }
    val first = remember { CodeBlockDraft() }
    val second = remember { CodeBlockDraft() }
    val stripeNeeded = !editing && listOf(first, second).take(blocks).any { it.source == "Generate" }
    val stripe by query("stripeBatches:configuration", enabled = stripeNeeded)
    if (!editing) Heading("New event", "Event administration")
    SectionTitle("Event details")
    settings.Input("name", "Event name")
    settings.Input("slug", if (editing) "Event link slug" else "Event link slug (optional)")
    settings.Input("eventDate", "Start date (YYYY-MM-DD)")
    settings.Input("eventEndDate", "End date (YYYY-MM-DD)")
    settings.Input("description", "Description (Markdown)", true)
    settings.Input("adminNote", "Admin note (only visible to admins)", true)
    SectionTitle("Attendee eligibility")
    val x = settings["identity"] == "x"
    Segments(listOf(false, true), x, { if (it) "X handle" else "Email" }) {
        settings["identity"] = if (it) "x" else "email"
    }
    if (!editing || !countDuplicates) {
        Toggle("Dynamic event (let attendees enroll themselves)", dynamic) { dynamic = it }
        if (!x) settings.Input("allowedDomains", "Allowed company email domains")
    }
    val listOnly = !dynamic && (x || settings["allowedDomains"].isBlank())
    val perEntry = listOnly && countDuplicates
    if (listOnly && !editing && createdId == null) {
        Toggle("Give one code per list entry", countDuplicates) { countDuplicates = it }
    }
    if (perEntry) Text("Each repeated email or X handle earns another code in the same claim.")
    settings.Input("contactEmail", "Organizer contact email")
    settings.Input("signInMessage", "Sign-in message (Markdown)", true)
    settings.Input("claimMessage", "Claim message (Markdown)", true)
    SectionTitle("Redemption instructions")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
        TextButton({ settings["claimInstructions"] = presetInstructions("Pro") }) { Text("Devin Pro") }
        TextButton({ settings["claimInstructions"] = presetInstructions("Max") }) { Text("Devin Max") }
        TextButton({ settings["claimInstructions"] = "" }) { Text("Clear") }
    }
    settings.Input("claimInstructions", "Instructions (Markdown)", true)
    if (!editing) {
        Field("Organizer email addresses", organizerEmails, { organizerEmails = it }, true)
        if (!dynamic) {
            Field(if (x) "Attendee X handles" else "Attendee email addresses", participants, { participants = it }, true)
            ImportCsv(x, { identities -> participants = listOf(participants, identities.joinToString("\n")).filter(String::isNotBlank).joinToString("\n") }, keepDuplicates = true)
        }
        SectionTitle("Event code blocks")
        val blockCounts = listOf("Add later", "One block", "Two blocks")
        Segments(blockCounts.indices.toList(), blocks, blockCounts::get) { blocks = it }
        listOf(first, second).take(blocks).forEachIndexed { index, draft ->
            key(index) { CodeBlockEditor(draft, index + 1, stripe) }
        }
        if (blocks == 2 && !perEntry) Segments(listOf("one", "all"), settings["claimMode"].ifBlank { "one" },
            { if (it == "all") "Claim both" else "Pick one" }) {
            settings["claimMode"] = it
        }
    }
    val valid = settings["name"].isNotBlank() && (!editing || settings["slug"].isNotBlank())
    val makingLiveCodes = stripeNeeded && stripe.value.flag("live")
    Operation(if (editing) "Save event" else if (createdId != null) "Finish attendee import" else "Create event",
        valid, confirmation = "Create codes in live Stripe for this event?".takeIf { makingLiveCodes && createdId == null }) {
        val payload = args(
            "name" to settings["name"].trim(), "slug" to settings["slug"].trim().ifBlank { null },
            "description" to settings["description"], "adminNote" to settings["adminNote"],
            "eventDate" to settings["eventDate"], "eventEndDate" to settings["eventEndDate"],
            "claimInstructions" to settings["claimInstructions"], "dynamic" to dynamic,
            "allowedDomains" to if (x) emptyList<String>() else splitAddresses(settings["allowedDomains"]),
            "identity" to if (x) "x" else "email", "signInMessage" to settings["signInMessage"],
            "claimMessage" to settings["claimMessage"], "contactEmail" to settings["contactEmail"],
        )
        if (editing) {
            backend.mutate("events:update", payload + args("id" to id))
            notice = "Event saved."
        } else {
            val newId = createdId ?: backend.mutate("events:create", payload + args(
                "claimMode" to if (!perEntry && blocks == 2 && settings["claimMode"] == "all") "all" else "one",
                "countDuplicateEntries" to true.takeIf { perEntry },
                "adminEmails" to splitAddresses(organizerEmails),
                "codeBlocks" to listOf(first, second).take(blocks).map { it.payload(stripe.value) },
            )).text("id").also {
                require(it.isNotBlank()) { "The event was created but its ID was not returned." }
                createdId = it
                notice = "Event created."
            }
            if (!dynamic) {
                val remaining = splitAddresses(participants, keepDuplicates = perEntry).toMutableList()
                while (remaining.isNotEmpty()) {
                    val group = remaining.take(500)
                    backend.mutate("emails:add", args("eventId" to newId, "emails" to group))
                    remaining.subList(0, group.size).clear()
                    participants = remaining.joinToString("\n")
                }
            }
            nav.root(Screen.Admin)
            nav.open(Route(Screen.EditEvent, newId))
        }
    }
    if (notice.isNotBlank()) Text(notice)
}

private class CodeBlockDraft {
    var source by mutableStateOf("Paste")
    val fields = FormState()
    val stripe = StripeDraft()
    var batchId by mutableStateOf("")
    fun payload(configuration: JsonElement?): Args {
        val name = fields["name"].trim().ifBlank { null }
        return when (source) {
            "Generate" -> args("name" to name, "generation" to stripe.payload(configuration))
            "Saved batch" -> args("name" to name, "batchId" to batchId.also { require(it.isNotBlank()) { "Choose a saved code batch." } })
            else -> args("name" to name, "value" to fields["value"].trim().ifBlank { null },
                "codes" to splitCodes(fields["codes"]).also { require(it.isNotEmpty() && it.size <= 500) { "Enter up to 500 codes per block." } })
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CodeBlockEditor(draft: CodeBlockDraft, index: Int, configuration: QueryState) {
    Panel {
        Text("Code block $index", style = MaterialTheme.typography.titleMedium)
        draft.fields.Input("name", "Block name")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            listOf("Paste", "Saved batch", "Generate").forEach { source ->
                Choice(source, draft.source == source) { draft.source = source }
            }
        }
        when (draft.source) {
            "Generate" -> StripeFields(draft.stripe, configuration)
            "Saved batch" -> BatchPicker(draft.batchId) { draft.batchId = it }
            else -> {
                draft.fields.Input("value", "Advertised value")
                draft.fields.Input("codes", "Codes (one per line)", true)
                ImportCsv(false, { rows ->
                    draft.fields["codes"] = listOf(draft.fields["codes"], rows.joinToString("\n"))
                        .filter(String::isNotBlank).joinToString("\n")
                }, codes = true)
            }
        }
    }
}

internal class StripeDraft {
    val fields = FormState(mapOf("quantity" to "1", "redemptions" to "1", "months" to "1"))
    var confirmLive by mutableStateOf(false)
    private var previous: Args? = null
    private var requestId = UUID.randomUUID().toString()

    fun payload(configuration: JsonElement?): Args {
        require(configuration.flag("configured")) { "Stripe is not configured for this deployment." }
        val live = configuration.flag("live")
        require(!live || confirmLive) { "Confirm you want to create live Stripe codes." }
        val name = fields["name"].trim()
        val cents = runCatching {
            fields["amount"].trim().toBigDecimal().movePointRight(2).setScale(0, RoundingMode.UNNECESSARY).intValueExact()
        }.getOrNull()
        val quantity = fields["quantity"].toIntOrNull()
        val redemptions = fields["redemptions"].toIntOrNull()
        val months = fields["months"].toIntOrNull()
        require(name.isNotBlank()) { "Enter a batch name." }
        require(cents != null && cents in 1..99_999_999) { "Enter a USD amount with up to two decimal places." }
        require(quantity != null && quantity in 1..500) { "Enter a quantity from 1 to 500." }
        require(redemptions != null && redemptions in 1..2) { "Choose one or two redemptions per code." }
        require(months != null && months in 1..12) { "Enter a duration from 1 to 12 months." }
        val prefix = fields["prefix"].trim()
        require(prefix.matches(Regex("[A-Za-z]{0,4}"))) { "Use up to four ASCII letters for the prefix." }
        val expiresAt = fields["expiry"].trim().takeIf { it.isNotBlank() }?.let {
            runCatching { LocalDate.parse(it).plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() - 1 }
                .getOrElse { throw IllegalArgumentException("Enter the expiry date as YYYY-MM-DD.") }
        }
        val result = args(
            "name" to name, "codePrefix" to prefix.uppercase().ifBlank { null }, "amountCents" to cents.toDouble(),
            "quantity" to quantity.toDouble(), "redemptionsPerCode" to redemptions.toDouble(),
            "durationMonths" to months.toDouble(), "expiresAt" to expiresAt?.toDouble(),
            "expectedLive" to live, "confirmLive" to confirmLive,
        )
        if (previous != null && previous != result) requestId = UUID.randomUUID().toString()
        previous = result
        return result + args("requestId" to requestId)
    }
}

@Composable
internal fun StripeFields(draft: StripeDraft, configuration: QueryState, retry: (() -> Unit)? = null) {
    when {
        configuration.loading -> Loading("Loading Stripe configuration…")
        configuration.error != null -> MessageBox(configuration.error, if (retry != null) "Retry" else null, retry ?: {})
        !configuration.value.flag("configured") -> MessageBox("Stripe is not configured.")
        else -> {
            val live = configuration.value.flag("live")
            Text(if (live) "Live Stripe mode" else "Stripe test mode", style = MaterialTheme.typography.titleMedium)
            draft.fields.Input("name", "Batch name")
            draft.fields.Input("prefix", "Code prefix (up to four letters)")
            draft.fields.Input("amount", "Value per code (USD)")
            draft.fields.Input("quantity", "Number of codes")
            draft.fields.Input("redemptions", "Redemptions per code (1 or 2)")
            draft.fields.Input("months", "Duration in months")
            draft.fields.Input("expiry", "Expiration date (optional, YYYY-MM-DD)")
            if (live) Toggle("I confirm these codes will be created in live Stripe.", draft.confirmLive) { draft.confirmLive = it }
        }
    }
}
