package ai.trydevin.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonElement

@Composable
internal fun Paged(name: String, params: Args, empty: String, content: @Composable (JsonElement) -> Unit) {
    var cursor by remember(params, name) { mutableStateOf<String?>(null) }
    var previous by remember(params, name) { mutableStateOf(emptyList<String?>()) }
    var retry by remember { mutableStateOf(0) }
    val state by query(name, params + pageArgs(cursor), retry = retry)
    QueryContent(state, { retry++ }) { data ->
        val rows = data.items("page")
        if (rows.isEmpty()) Text(empty)
        rows.forEach { content(it) }
        if (previous.isNotEmpty()) OutlinedButton({
            cursor = previous.last(); previous = previous.dropLast(1)
        }) { Text("Previous page") }
        val next = data.text("continueCursor")
        if (!data.flag("isDone") && next.isNotBlank()) OutlinedButton({
            previous = previous + cursor
            cursor = next
        }) { Text("Next page") }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AttendeeInventory(event: JsonElement, global: Boolean) {
    val backend = LocalBackend.current
    val id = event.text("_id")
    val base = args("eventId" to id)
    val dynamic = event.flag("dynamic") || event.items("allowedDomains").isNotEmpty()
    val perEntry = event.flag("countDuplicateEntries")
    val x = event.text("identity") == "x"
    var retry by remember { mutableStateOf(0) }
    val summary by query("emails:summary", base, retry = retry)
    var tab by rememberSaveable { mutableStateOf("Attendees") }
    SectionTitle(if (dynamic) "Claimants" else "Attendee list")
    QueryContent(summary, { retry++ }) { stats ->
        Text("${stats.count("total")} attendees · ${stats.count("claimed")} claimed · ${stats.count("unclaimed")} unclaimed")
        if (perEntry) Text("${stats.count("totalEntries")} entries. Repeated uploads add more codes.")
    }
    Segments(listOf("Attendees", "Flagged", "Cooldowns", "Blacklist hits"), tab, { it }) { tab = it }
    key(tab) {
        when (tab) {
            "Flagged" -> FlaggedEntries(id)
            "Cooldowns" -> Cooldowns(id)
            "Blacklist hits" -> BlacklistHits(id)
            else -> {
                var input by rememberSaveable { mutableStateOf("") }
                var notice by remember { mutableStateOf("") }
                var filter by rememberSaveable { mutableStateOf("all") }
                var search by rememberSaveable { mutableStateOf("") }
                var applied by rememberSaveable { mutableStateOf("") }
                if (!dynamic) Panel {
                    val label = if (x) "X handles" else "Email addresses"
                    Field(label, input, { input = it }, true)
                    ImportCsv(x, { rows -> input = listOf(input, rows.joinToString("\n")).filter(String::isNotBlank).joinToString("\n") }, keepDuplicates = perEntry)
                    val entries = splitAddresses(input, keepDuplicates = perEntry)
                    Operation("Add attendees", entries.isNotEmpty()) {
                        val remaining = entries.toMutableList()
                        var added = 0
                        var flagged = 0
                        while (remaining.isNotEmpty()) {
                            val group = remaining.take(500)
                            val result = backend.mutate("emails:add", base + args("emails" to group))
                            added += result.count("added")
                            flagged += result.count("flagged")
                            remaining.subList(0, group.size).clear()
                            input = remaining.joinToString("\n")
                        }
                        notice = "$added added · $flagged flagged"
                    }
                    Operation("Remove unclaimed attendees", secondary = true,
                        confirmation = "Remove unclaimed attendees and release their reserved codes?") {
                        var cursor: String? = null
                        var removed = 0
                        do {
                            val result = backend.mutate("emails:removeUnclaimed", base + args("cursor" to cursor))
                            removed += result.count("removed")
                            cursor = result.text("cursor").ifBlank { null }
                        } while (result.flag("hasMore") && cursor != null)
                        notice = "Removed $removed unclaimed attendees."
                    }
                    if (global) Operation("Remove all attendees", secondary = true,
                        confirmation = "Remove the attendee list? Previously claimed codes remain claimed.") {
                        var removed = 0
                        do {
                            val result = backend.mutate("emails:removeAll", base)
                            removed += result.count("removed")
                        } while (result.flag("hasMore"))
                        notice = "Removed $removed attendees."
                    }
                    if (notice.isNotBlank()) Text(notice)
                }
                Field("Search attendees", search, { search = it })
                OutlinedButton({ applied = search.trim() }) { Text("Search") }
                if (!dynamic) {
                    Segments(listOf("all", "claimed", "unclaimed"), filter, { it.replaceFirstChar(Char::uppercase) }) { filter = it }
                }
                Paged("emails:listPage", base + args("filter" to filter, "search" to applied), "No matching attendees.") { row ->
                    key(row.text("email")) { AttendeeRow(id, row) }
                }
                ExportCsv("${event.text("slug")}-attendees.csv", "Export attendees") {
                    listOf(listOf(if (x) "X handle" else "email", "name", "claimed", "codes")) +
                        backend.collectPages("emails:listPage", base).flatMap(::attendeeExportRows)
                }
            }
        }
    }
}

internal fun attendeeExportRows(row: JsonElement): List<List<String>> {
    val email = row.text("email")
    val name = row.text("name")
    val entries = row.count("entryCount").coerceAtLeast(1)
    val codes = row.items("claimedCodes").map { it.asText() }
    return List(entries) { index ->
        // Keep all-block claims and any historical codes from a longer list without adding entries.
        val value = if (index == entries - 1) codes.drop(index).joinToString(" ") else codes.getOrNull(index).orEmpty()
        listOf(email, name, (index < codes.size).toString(), value)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AttendeeRow(eventId: String, row: JsonElement) {
    val backend = LocalBackend.current
    val email = row.text("email")
    Panel {
        Text(email, style = MaterialTheme.typography.titleMedium)
        if (row.count("entryCount") > 1) Text("${row.count("entryCount")} entries")
        if (row.text("name").isNotBlank()) Text(row.text("name"))
        Text(if (row.flag("blocked")) "Blocked" else if (row.flag("claimed")) "Claimed" else "Unclaimed")
        row.items("claimedCodes").forEach { Text(it.asText()) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            if (row.flag("claimed")) Operation("Allow reclaim", secondary = true,
                confirmation = "Reset this attendee’s claim so they can claim again?") {
                backend.mutate("claims:allowReclaim", args("eventId" to eventId, "email" to email))
            }
            val rowId = row.text("id")
            if (rowId.isNotBlank()) {
                val blocked = row.flag("blocked")
                Operation(if (blocked) "Unblock" else "Block", secondary = true,
                    confirmation = if (blocked) "Restore access for $email?" else "Block $email from claiming at this event?") {
                    backend.mutate("emails:setBlocked", args("id" to rowId, "blocked" to !blocked))
                }
                Operation("Remove", secondary = true, confirmation = "Remove $email from this attendee list?") {
                    backend.mutate("emails:remove", args("id" to rowId))
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FlaggedEntries(id: String) {
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    var summary by remember { mutableStateOf("") }
    val flagged by query("emails:listFlagged", args("eventId" to id), retry = retry)
    QueryContent(flagged, { retry++ }) { data ->
        val rows = data.items("entries")
        if (rows.isEmpty()) Text("No flagged entries.")
        else Operation(if (data.flag("hasMore")) "Approve displayed" else "Approve all",
            secondary = true, confirmation = "Approve the ${rows.size} displayed flagged entries?") {
            var approved = 0
            var skipped = 0
            var failed = 0
            for (row in rows) {
                try {
                    if (backend.mutate("emails:approveFlagged", args("id" to row.text("_id"))).asText() == "true") approved++
                    else skipped++
                } catch (cancellation: CancellationException) {
                    throw cancellation
                } catch (_: Exception) { failed++ }
            }
            summary = "$approved approved · $skipped already resolved · $failed failed"
        }
        if (summary.isNotBlank()) Text(summary)
        rows.forEach { row ->
            key(row.text("_id")) {
                Panel {
                    Text(row.text("email"), style = MaterialTheme.typography.titleMedium)
                    if (row.count("entryCount") > 1) Text("${row.count("entryCount")} entries")
                    Text("${row.count("claimCount")} prior claims")
                    val matches = row.items("matchedEvents").joinToString { it.text("name") }
                    if (matches.isNotBlank()) Text("Also listed at $matches")
                    val hidden = row.count("otherMatchCount")
                    if (hidden > 0) Text("Matched $hidden other events")
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                        Operation("Approve") { backend.mutate("emails:approveFlagged", args("id" to row.text("_id"))) }
                        Operation("Reject", secondary = true, confirmation = "Reject ${row.text("email")}?") {
                            backend.mutate("emails:rejectFlagged", args("id" to row.text("_id")))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Cooldowns(id: String) {
    val backend = LocalBackend.current
    var waivedOnly by rememberSaveable { mutableStateOf(false) }
    Segments(listOf(false, true), waivedOnly, { if (it) "Waived" else "On cooldown" }) { waivedOnly = it }
    Paged(if (waivedOnly) "emails:listWaivedCooldowns" else "emails:listCooldowns",
        args("eventId" to id), "No matching cooldowns.") { row ->
        key(row.text("id")) { Panel {
            Text(row.text("email"), style = MaterialTheme.typography.titleMedium)
            Text("${row.count("recent")} recent events")
            row.number("eligibleAt")?.let { Text("Eligible again ${date(it)}") }
            val waived = row.flag("waived")
            Operation(if (waived) "Restore cooldown" else "Waive cooldown", secondary = true,
                confirmation = "Change the cooldown for this attendee at this event?") {
                backend.mutate("emails:setCooldownWaived", args("id" to row.text("id"), "waived" to !waived))
            }
        } }
    }
}

@Composable
private fun BlacklistHits(id: String) {
    var retry by remember { mutableStateOf(0) }
    val state by query("blacklist:listHits", args("eventId" to id), retry = retry)
    QueryContent(state, { retry++ }) { data ->
        if (data.items().isEmpty()) Text("No blacklisted claim attempts.")
        data.items().forEach { hit ->
            Panel {
                Text(hit.text("email"))
                hit.number("lastAttemptAt")?.let { Text("Last attempted ${date(it)}") }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CodeInventory(event: JsonElement, global: Boolean) {
    val backend = LocalBackend.current
    val id = event.text("_id")
    val base = args("eventId" to id)
    var retry by remember { mutableStateOf(0) }
    val stats by query("codes:summary", base, retry = retry)
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var codes by rememberSaveable { mutableStateOf("") }
    var newBlock by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    var notice by remember { mutableStateOf("") }
    SectionTitle("Codes")
    QueryContent(stats, { retry++ }) { summary ->
        Text("${summary.count("total")} total · ${summary.count("claimed")} claimed · ${summary.count("dispensable")} available")
        if (summary.count("stripeClaimed") > 0) Text("${summary.count("stripeRedeemed")} Stripe codes redeemed")
        val types = summary.items("blockTypes").map { it.asText() }
        val filter = selected?.takeIf { it in types }
        val chosen = codeUploadType(types, filter)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            Choice("All codes", !newBlock && filter == null) { selected = null; newBlock = false }
            for (type in types) Choice(type.ifBlank { "Default block" }, !newBlock && filter == type) { selected = type; newBlock = false }
            if (types.size < 2) Choice("New block", newBlock) { newBlock = true }
        }
        if (newBlock) Field("New block name", name, { name = it })
        if (chosen != null && !newBlock) key(chosen) {
            EditBlock(event, chosen, summary.items("blocks").firstOrNull { it.text("type") == chosen }, global)
        }
        val codeType = if (newBlock) name.trim() else chosen
        Panel {
            if (codeType == null) Text("Choose a code block before adding codes.")
            Field("Codes (one per line)", codes, { codes = it }, true)
            ImportCsv(false, { rows -> codes = listOf(codes, rows.joinToString("\n")).filter(String::isNotBlank).joinToString("\n") }, codes = true)
            Operation("Add codes", codeType != null && splitCodes(codes).isNotEmpty() && (!newBlock || name.isNotBlank())) {
                val remaining = splitCodes(codes).toMutableList()
                var added = 0
                var skipped = 0
                while (remaining.isNotEmpty()) {
                    val group = remaining.take(500)
                    val result = backend.mutate("codes:add", base + args("codes" to group, "codeType" to codeType?.ifBlank { null }))
                    added += result.count("added")
                    skipped += result.count("skipped")
                    remaining.subList(0, group.size).clear()
                    codes = remaining.joinToString("\n")
                }
                notice = "$added added · $skipped skipped"
                selected = codeType
                newBlock = false
            }
            if (notice.isNotBlank()) Text(notice)
        }
        if (global && summary.count("stripeClaimed") > 0) Operation("Sync Stripe redemptions", secondary = true,
            confirmation = "Refresh redemption totals from Stripe for this event?") {
            backend.mutate("codes:syncStripeRedemptions", base)
        }
        Paged("codes:listPage", base + args("codeType" to filter?.takeUnless { newBlock }), "No codes yet.") { row ->
            key(row.text("_id")) { CodeRow(row) }
        }
        ExportCsv("${event.text("slug")}-codes.csv", "Export codes") {
            listOf(listOf("code", "code block", "claimed by", "reserved for")) +
                backend.collectPages("codes:listPage", base).map {
                    listOf(it.text("code"), it.text("codeType"), it.text("claimedBy"), it.text("reservedFor"))
                }
        }
    }
}

internal fun codeUploadType(types: List<String>, selected: String?): String? =
    selected?.takeIf { it in types } ?: if (types.isEmpty()) "" else types.singleOrNull()

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EditBlock(event: JsonElement, type: String, stats: JsonElement?, global: Boolean) {
    val backend = LocalBackend.current
    val base = args("eventId" to event.text("_id"), "codeType" to type.ifBlank { null })
    var value by rememberSaveable { mutableStateOf(event.field("codeTypeValues").text(blockKey(type))) }
    var rename by rememberSaveable { mutableStateOf(type) }
    val archived = event.items("archivedCodeTypes").any { it.asText() == type }
    Panel {
        Text(type.ifBlank { "Default code block" }, style = MaterialTheme.typography.titleMedium)
        Text("${stats.count("claimed")} claimed · ${stats.count("available")} unclaimed")
        stats.number("expiryMin")?.let { Text("Earliest expiration: ${date(it)}") }
        Field("Advertised value", value, { value = it })
        Operation("Save value", secondary = true) {
            backend.mutate("codes:setTypeValue", base + args("value" to value))
        }
        Field("Block name", rename, { rename = it })
        Operation("Rename block", rename.isNotBlank() && rename.trim() != type, secondary = true) {
            backend.mutate("codes:renameType", args("eventId" to event.text("_id"), "from" to type.ifBlank { null }, "to" to rename.trim()))
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            if (global) {
                Operation(if (archived) "Reopen block" else "Archive block", secondary = true,
                    confirmation = "Change availability for this block? This may update linked Stripe codes.") {
                    backend.mutate("codes:setTypeArchived", base + args("archived" to !archived))
                }
                if (event.field("stripeArchiveSync").field(blockKey(type)).text("status") == "failed") {
                    Operation("Retry Stripe sync", secondary = true, confirmation = "Retry syncing this block with Stripe?") {
                        backend.mutate("codes:retryStripeSync", base)
                    }
                }
            }
            Operation("Remove block", secondary = true, confirmation = "Delete the unclaimed codes in this block? Claimed codes are retained.") {
                backend.mutate("codes:removeType", base)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CodeRow(row: JsonElement) {
    val backend = LocalBackend.current
    val code = row.text("code")
    val identity = row.text("claimedBy")
    Panel {
        PromoCode(code, prominent = false)
        if (identity.isNotBlank()) Text("Claimed by $identity")
        if (row.text("reservedFor").isNotBlank()) Text("Reserved for ${row.text("reservedFor")}")
        row.number("expiresAt")?.let { Text("Expires ${date(it)}") }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            CopyButton("Copy", code, sensitive = true)
            if (identity.isNotBlank()) Operation("Release code", secondary = true,
                confirmation = "Take this code back from $identity and return it to the pool?") {
                backend.mutate("codes:release", args("id" to row.text("_id"), "claimedBy" to identity))
            } else Operation("Remove code", secondary = true, confirmation = "Remove $code from this event?") {
                backend.mutate("codes:remove", args("id" to row.text("_id")))
            }
        }
    }
}
