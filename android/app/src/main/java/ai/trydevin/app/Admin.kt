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
import kotlinx.serialization.json.JsonElement

@Composable
internal fun AdminRoute(route: Route) {
    val signedIn = LocalSignedIn.current
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    val access by query("admins:accessLevel", enabled = backend.signedIn, retry = retry)
    Page {
        when {
            !signedIn -> SignInPrompt("Sign in to access the control room.")
            !backend.signedIn -> Loading("Connecting your account…")
            else -> QueryContent(access, { retry++ }) { role ->
                val global = role.flag("isGlobalAdmin")
                val globalOnly = route.screen in setOf(Screen.NewEvent, Screen.Admins, Screen.Blacklist, Screen.CodeLibrary, Screen.NewBatch, Screen.Batch)
                if (!role.flag("hasEventAccess") || (globalOnly && !global)) {
                    Heading("Access restricted")
                    Text(if (globalOnly) "Only system admins can access this page." else "This page is for event organizers.")
                    return@QueryContent
                }
                when (route.screen) {
                    Screen.Admin -> Dashboard(global)
                    Screen.NewEvent -> EventForm(null)
                    Screen.EditEvent -> EditEvent(route.value, global)
                    Screen.WalkUpAdmin -> WalkUpAdmin(route.value)
                    Screen.Admins -> AdminDirectory()
                    Screen.Blacklist -> Blacklist()
                    Screen.CodeLibrary -> CodeLibrary()
                    Screen.NewBatch -> NewBatch(route.value.ifBlank { null })
                    Screen.Batch -> BatchDetails(route.value)
                    else -> Unit
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Dashboard(global: Boolean) {
    val nav = LocalNavigation.current
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    val managed by query("events:listManaged", retry = retry)
    var search by rememberSaveable { mutableStateOf("") }
    var archived by rememberSaveable { mutableStateOf(false) }
    var limit by rememberSaveable { mutableStateOf(10) }
    Heading("Control room", "Event administration")
    if (global) FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
        Button({ nav.open(Route(Screen.NewEvent)) }) { Text("New event") }
        OutlinedButton({ nav.open(Route(Screen.CodeLibrary)) }) { Text("Code library") }
        OutlinedButton({ nav.open(Route(Screen.Admins)) }) { Text("System admins") }
        OutlinedButton({ nav.open(Route(Screen.Blacklist)) }) { Text("Blacklist") }
    }
    AttendeeHistory()
    SectionTitle("Events")
    Field("Search events", search, { search = it; limit = 10 })
    FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
        Choice("Active", !archived) { archived = false; limit = 10 }
        Choice("Archived", archived) { archived = true; limit = 10 }
    }
    QueryContent(managed, { retry++ }) { rows ->
        val events = rows.items().filter {
            it.flag("archived") == archived && listOf(it.text("name"), it.text("slug"), it.text("description"))
                .any { text -> text.contains(search.trim(), ignoreCase = true) }
        }
        val visible = events.take(limit)
        if (global && visible.isNotEmpty()) Operation("Sync Stripe redemptions", secondary = true,
            confirmation = "Refresh redemption totals from Stripe for the displayed events?") {
            visible.map { it.text("_id") }.chunked(5).forEach {
                backend.mutate("codes:syncAllStripeRedemptions", args("eventIds" to it))
            }
        }
        if (visible.isEmpty()) MessageBox("No matching events.")
        visible.chunked(5).forEach { group ->
            key(group.map { it.text("_id") }) { DashboardGroup(group, retry) }
        }
        if (events.size > limit) OutlinedButton({ limit += 10 }) { Text("More events") }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DashboardGroup(events: List<JsonElement>, retry: Int) {
    val nav = LocalNavigation.current
    val backend = LocalBackend.current
    val stats by query("events:dashboardStats", args("eventIds" to events.map { it.text("_id") }), retry = retry)
    events.forEach { event ->
        key(event.text("_id")) {
            val id = event.text("_id")
            val status = stats.value.field(id)
            Panel {
                Text(event.text("name"), style = MaterialTheme.typography.titleMedium)
                EventDates(event)
                if (event.flag("unpublished")) Text("Unpublished")
                if (event.flag("archived")) Text("Archived")
                if (status.exists()) {
                    Text("${status.count("claimedCodes")} claimed · ${status.count("remainingCodes")} remaining")
                    Text("${status.count("pendingRequests")} pending · ${status.count("flaggedCount")} flagged")
                    if (status.count("stripeClaimedCodes") > 0) Text("${status.count("stripeRedeemedCodes")} redeemed in Stripe")
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                    Button({ nav.open(Route(Screen.EditEvent, id)) }) { Text("Manage") }
                    Operation(if (event.flag("favorite")) "Unstar" else "Star event", secondary = true) {
                        backend.mutate("favorites:set", args("eventId" to id, "favorite" to !event.flag("favorite")))
                    }
                }
            }
        }
    }
}

@Composable
internal fun AttendeeHistory() {
    val nav = LocalNavigation.current
    var input by rememberSaveable { mutableStateOf("") }
    var search by rememberSaveable { mutableStateOf("") }
    var retry by remember { mutableStateOf(0) }
    val matches by query("events:searchByAttendee", args("query" to search), enabled = search.isNotBlank(), retry = retry)
    Panel {
        Text("Attendee history", style = MaterialTheme.typography.titleMedium)
        Field("Email or X handle", input, { input = it })
        OutlinedButton({ search = input.trim() }, enabled = input.isNotBlank()) { Text("Search attendee") }
        if (search.isNotBlank()) QueryContent(matches, { retry++ }) { data ->
            val rows = data.items("results")
            if (rows.isEmpty()) Text("No event history found.")
            rows.forEach { result ->
                Text(result.text("name"), style = MaterialTheme.typography.titleMedium)
                Text(listOfNotNull(
                    "Eligible".takeIf { result.flag("participant") },
                    "Blocked".takeIf { result.flag("blocked") },
                    "Flagged".takeIf { result.flag("flagged") },
                    "Blacklisted".takeIf { result.flag("blacklistRejected") },
                    "Claimed: ${result.text("claimedCode")}".takeIf { result.text("claimedCode").isNotBlank() },
                    result.text("accessRequest").ifBlank { null },
                ).joinToString(" · "))
                TextButton({ nav.open(Route(Screen.EditEvent, result.text("_id"))) }) { Text("Manage event") }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EditEvent(id: String, global: Boolean) {
    val nav = LocalNavigation.current
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    val gate by query("admins:canManageEvent", args("eventId" to id), retry = retry)
    val eventState by query("events:get", args("id" to id), enabled = gate.value.flag("allowed"), retry = retry)
    var tab by rememberSaveable { mutableStateOf("Overview") }
    QueryContent(gate, { retry++ }) { access ->
        if (!access.flag("allowed")) {
            Heading(if (access.flag("invalidId")) "Event not found" else "Access restricted")
            return@QueryContent
        }
        QueryContent(eventState, { retry++ }) eventContent@{ event ->
            if (!event.exists()) { Heading("Event not found"); return@eventContent }
            val slug = event.text("slug")
            Heading(event.text("name"), "Manage event")
            EventDates(event)
            if (event.field("unpublishedAt").exists()) Text("Unpublished")
            if (event.field("archivedAt").exists()) Text("Archived")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                OutlinedButton({ nav.open(Route(Screen.Event, slug)) }) { Text("Claim page") }
                OutlinedButton({ nav.open(Route(Screen.EventQr, slug)) }) { Text("Event QR") }
                OutlinedButton({ nav.open(Route(Screen.WalkUpAdmin, slug)) }) { Text("Walk-up") }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                (listOf("Overview", "Details", "Attendees", "Codes", "Organizers") + if (global) listOf("Stripe") else emptyList())
                    .forEach { label -> Choice(label, tab == label) { tab = label } }
            }
            when (tab) {
                "Details" -> EventForm(event)
                "Attendees" -> AttendeeInventory(event, global)
                "Codes" -> CodeInventory(event, global)
                "Organizers" -> AdminDirectory(id)
                "Stripe" -> if (global) EventBatches(id)
                else -> {
                    Markdown(event.text("description"))
                    if (event.text("adminNote").isNotBlank()) Panel {
                        Text("Admin note · Admins only", style = MaterialTheme.typography.titleMedium)
                        Markdown(event.text("adminNote"))
                    }
                    val mode = event.text("claimMode") == "all"
                    if (event.items("codeTypes").size > 1) Operation(
                        if (mode) "Let attendees choose one code" else "Dispense from every block", secondary = true,
                        confirmation = "Change the claim mode for this event?",
                    ) { backend.mutate("events:setClaimMode", args("id" to id, "claimMode" to if (mode) "one" else "all")) }
                    val unpublished = event.field("unpublishedAt").exists()
                    Operation(if (unpublished) "Publish event" else "Unpublish event", secondary = true,
                        confirmation = if (unpublished) "Make the event claim page available?" else "Hide the claim page and stop new claims?") {
                        backend.mutate("events:setPublished", args("id" to id, "published" to unpublished))
                    }
                    if (global) {
                        val archived = event.field("archivedAt").exists()
                        Operation(if (archived) "Restore event" else "Archive event", secondary = true,
                            confirmation = if (archived) "Restore this event?" else "Archive this event and stop new claims?") {
                            backend.mutate("events:setArchived", args("id" to id, "archived" to !archived))
                        }
                        Operation("Delete event", confirmation = "Permanently delete this event, participant list, and app codes? Stripe codes won’t be revoked.") {
                            backend.mutate("events:remove", args("id" to id))
                            nav.root(Screen.Admin)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AdminDirectory(eventId: String? = null) {
    val backend = LocalBackend.current
    val module = if (eventId == null) "admins" else "eventAdmins"
    val base = args("eventId" to eventId)
    var retry by remember { mutableStateOf(0) }
    var addresses by rememberSaveable { mutableStateOf("") }
    var notice by remember { mutableStateOf("") }
    val entries by query("$module:list", base, retry = retry)
    Heading(if (eventId == null) "System admins" else "Event organizers")
    Panel {
        Field("Email addresses", addresses, { addresses = it }, multiline = true)
        val emails = splitAddresses(addresses)
        Operation(if (emails.size == 1) "Add admin" else "Add admins", emails.isNotEmpty()) {
            if (emails.size == 1) {
                backend.mutate("$module:add", base + args("email" to emails.single()))
                notice = "Admin added."
            } else {
                var added = 0
                var skipped = 0
                for (chunk in emails.chunked(100)) {
                    val response = backend.mutate("$module:addMany", base + args("emails" to chunk))
                    added += response.count("added")
                    skipped += response.count("skipped")
                }
                notice = "$added added · $skipped skipped"
            }
            addresses = ""
        }
        if (notice.isNotBlank()) Text(notice)
    }
    QueryContent(entries, { retry++ }) { data ->
        if (data.items().isEmpty()) Text("No admins yet.")
        data.items().forEach { admin ->
            key(admin.text("_id")) {
                Panel {
                    Text(admin.text("email") + if (admin.flag("isSelf")) " (you)" else "")
                    Operation("Remove admin", secondary = true, confirmation = "Remove access for ${admin.text("email")}?") {
                        backend.mutate("$module:remove", args("id" to admin.text("_id")))
                    }
                }
            }
        }
    }
}

@Composable
private fun Blacklist() {
    val backend = LocalBackend.current
    var retry by remember { mutableStateOf(0) }
    var email by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf("") }
    var search by rememberSaveable { mutableStateOf("") }
    val entries by query("blacklist:list", retry = retry)
    val attendees by query("emails:searchAttendees", args("query" to search), enabled = search.isNotBlank(), retry = retry)
    Heading("Email blacklist", "System administration")
    Text("Blacklisted email addresses can’t claim codes.")
    Panel {
        Field("Email address", email, { email = it })
        Operation("Blacklist email", email.isNotBlank(), confirmation = "Block ${email.trim()} across all events?") {
            backend.mutate("blacklist:add", args("email" to email.trim()))
            email = ""
        }
    }
    Field("Filter blacklisted emails", filter, { filter = it })
    QueryContent(entries, { retry++ }) { data ->
        val rows = data.items().filter { it.text("email").contains(filter.trim(), ignoreCase = true) }
        if (rows.isEmpty()) Text("No matching blacklist entries.")
        rows.forEach { row ->
            key(row.text("_id")) {
                Panel {
                    Text(row.text("email"))
                    Operation("Remove from blacklist", secondary = true, confirmation = "Allow ${row.text("email")} to participate again?") {
                        backend.mutate("blacklist:remove", args("id" to row.text("_id")))
                    }
                }
            }
        }
    }
    Panel {
        Text("Find an attendee", style = MaterialTheme.typography.titleMedium)
        var input by rememberSaveable { mutableStateOf("") }
        Field("Search by email", input, { input = it })
        OutlinedButton({ search = input.trim() }, enabled = input.isNotBlank()) { Text("Search") }
        if (search.isNotBlank()) QueryContent(attendees, { retry++ }) { matches ->
            val rows = matches.items("attendees")
            if (rows.isEmpty()) Text("No matching attendees.")
            rows.forEach { row ->
                Text(row.text("email"))
                TextButton({ email = row.text("email") }) { Text("Use this email") }
            }
        }
    }
    AttendeeHistory()
}

internal fun JsonElement?.count(name: String) = number(name)?.toInt() ?: 0
internal fun splitAddresses(text: String) = text.trim().split(Regex("[\\s,;]+")).filter(String::isNotBlank).distinctBy(String::lowercase)
internal fun splitCodes(text: String) = text.lineSequence().flatMap { it.split(',').asSequence() }.map(String::trim).filter(String::isNotBlank).distinct().toList()
