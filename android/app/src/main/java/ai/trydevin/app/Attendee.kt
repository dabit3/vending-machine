package ai.trydevin.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun AttendeeRoute(route: Route) {
    when (route.screen) {
        Screen.Home -> Home()
        Screen.Event -> ClaimEvent(route.value)
        Screen.EventQr -> EventQr(route.value)
        Screen.WalkUpClaim -> WalkUpClaim(route.value)
        Screen.Pickup -> Pickup(route.value)
        Screen.MyCodes -> MyCodes()
        Screen.GetStarted -> GetStarted()
        Screen.Privacy, Screen.Terms -> Legal(route.screen)
        else -> Page { Heading("Page not found"); Text("Check the Try Devin link and try again.") }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Home() {
    val nav = LocalNavigation.current
    val signedIn = LocalBackend.current.signedIn
    var retry by remember { mutableStateOf(0) }
    val events by query("events:mine", enabled = signedIn, retry = retry)
    val starred by query("favorites:mine", enabled = signedIn, retry = retry)
    val managed by query("events:latestManaged", enabled = signedIn, retry = retry)
    var link by rememberSaveable { mutableStateOf("") }
    var invalid by rememberSaveable { mutableStateOf(false) }
    Page {
        Heading("Try Devin", "Event credit distribution")
        Text(if (signedIn) "Welcome back. You’re eligible for the events listed here." else "Sign in to claim your credits.",
            style = MaterialTheme.typography.bodyLarge)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            if (signedIn) Button({ nav.root(Screen.MyCodes) }) { Text("My codes") }
            else {
                Button({ nav.open(Route(Screen.SignIn)) }) { Text("Sign in") }
                OutlinedButton({ nav.open(Route(Screen.SignIn)) }) { Text("Create an account") }
            }
            TextButton({ nav.open(Route(Screen.GetStarted)) }) { Text("Get started with Devin") }
        }
        Panel {
            Text("Already have an event link?", style = MaterialTheme.typography.titleMedium)
            Text("Open the link from your organizer or scan their QR code.")
            Field("Event link or slug", link, { link = it; invalid = false })
            if (invalid) Text("Enter a Try Devin event link or slug.", color = MaterialTheme.colorScheme.error)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                Button(onClick = {
                    val raw = link.trim()
                    val route = tryDevinRoute(raw) ?: raw.takeIf(::validSlug)?.let { Route(Screen.Event, it) }
                    if (route == null || route.screen == Screen.NotFound) invalid = true else nav.open(route)
                }, enabled = link.isNotBlank()) { Text("Open event") }
                OutlinedButton(nav.scan) { Text("Scan QR") }
            }
        }
        if (signedIn) {
            QueryContent(starred, { retry++ }) { rows ->
                if (rows.items().isNotEmpty()) {
                    SectionTitle("Starred events")
                    rows.items().forEach { row -> EventCard(row, row.flag("manages"), true) }
                }
            }
            QueryContent(managed, { retry++ }) { rows ->
                if (rows.items().isNotEmpty()) {
                    SectionTitle("Recent managed events")
                    rows.items().forEach { row ->
                        EventCard(row, true, starred.value.items().any { it.text("_id") == row.text("_id") })
                    }
                }
            }
            SectionTitle("Your events")
            QueryContent(events, { retry++ }) { rows ->
                if (rows.items().isEmpty()) Text("Not seeing your event? Contact the event organizer.")
                rows.items().forEach { EventCard(it, false, it.flag("favorite")) }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            TextButton({ nav.open(Route(Screen.Privacy)) }) { Text("Privacy") }
            TextButton({ nav.open(Route(Screen.Terms)) }) { Text("Terms") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EventCard(row: JsonElement, managed: Boolean, starred: Boolean) {
    val nav = LocalNavigation.current
    val backend = LocalBackend.current
    Panel {
        Text(row.text("name"), style = MaterialTheme.typography.titleMedium)
        EventDates(row)
        Markdown(row.text("description"))
        if (row.flag("claimed")) Text("Claimed", style = MaterialTheme.typography.labelMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
            Button({
                nav.open(if (managed) Route(Screen.EditEvent, row.text("_id")) else Route(Screen.Event, row.text("slug")))
            }) { Text(if (managed) "Manage" else "View event") }
            Operation(if (starred) "Unstar" else "Star event", secondary = true) {
                backend.mutate("favorites:set", args("eventId" to row.text("_id"), "favorite" to !starred))
            }
        }
    }
}

@Composable
internal fun EventDates(event: JsonElement) {
    val start = event.text("eventDate")
    val end = event.text("eventEndDate")
    if (start.isNotBlank()) Text(if (end.isNotBlank() && end != start) "$start – $end" else start,
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ClaimEvent(slug: String) {
    val backend = LocalBackend.current
    val nav = LocalNavigation.current
    val session = LocalSignedIn.current
    var retry by remember { mutableStateOf(0) }
    var preview by rememberSaveable { mutableStateOf(false) }
    var instructionsRead by rememberSaveable { mutableStateOf(false) }
    var chooseReadOpen by rememberSaveable { mutableStateOf(false) }
    var dispensedInstructionCount by rememberSaveable { mutableStateOf(0) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var result by remember { mutableStateOf<JsonElement?>(null) }
    var syncStatus by remember { mutableStateOf("") }
    val eventState by query("events:getBySlug", args("slug" to slug), retry = retry)
    val eligibility by query("claims:eligibility", args("slug" to slug, "preview" to preview),
        enabled = backend.signedIn && eventState.value.exists(), retry = retry)
    val x = eventState.value.text("identity") == "x"
    val syncX = x && eligibility.value.text("reason") == "no_x_account" && backend.signedIn && !preview
    LaunchedEffect(syncX, retry) {
        if (syncX) {
            syncStatus = "Connecting your X account…"
            try {
                val response = backend.action("xAccounts:sync")
                syncStatus = if (response.flag("ok")) "" else "Link the X account you registered with in Manage account."
            } catch (failure: kotlinx.coroutines.CancellationException) {
                throw failure
            } catch (_: Exception) {
                syncStatus = "Couldn’t sync your X account. Retry or check Manage account."
            }
        } else syncStatus = ""
    }
    Page {
        QueryContent(eventState, { retry++ }) { event ->
            if (!event.exists()) {
                Heading("Event not found")
                Panel {
                    Text("There is no event at this address.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("/$slug", fontFamily = CodeFont)
                }
                return@QueryContent
            }
            Heading(event.text("name"), "Event credits")
            EventDates(event)
            Markdown(event.text("description"))
            if (event.flag("viewerIsAdmin")) Panel {
                Text(if (event.flag("unpublished")) "This event is unpublished — only admins can see this page" else "You’re an admin for this event")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                    OutlinedButton({ nav.open(Route(Screen.EditEvent, event.text("_id"))) }) { Text("Manage") }
                    Choice("Attendee preview", preview) {
                        preview = !preview
                        instructionsRead = false
                        chooseReadOpen = false
                        dispensedInstructionCount = 0
                        result = null
                    }
                }
            }
            val access = eligibility.value
            val saved = access.items("claimedCodes")
                .ifEmpty { listOfNotNull(access.field("claimed")?.takeIf { it.exists() }) }
            val latest = result.items("codes")
            val claims = if (latest.size > saved.size) latest else saved
            if (claims.isNotEmpty()) {
                Receipt(claims, event.text("claimInstructions"), result.text("emailedTo"))
                val pending = access.count("pendingEntries")
                if (pending > 0 && claims.size == saved.size && backend.signedIn && !preview) {
                    Operation("Claim $pending more ${if (pending == 1) "code" else "codes"}") {
                        result = backend.mutate("claims:claim", args("slug" to slug)).requireSuccess()
                    }
                }
                Button({ nav.root(Screen.MyCodes) }) { Text("My codes") }
            } else if (result.flag("ok") && result.text("email").isNotBlank()) {
                MessageBox("Check your inbox. Your code was sent to ${result.text("email")}.")
            }
            val liveTypes = event.items("codeTypes").map { it.asText() }
            val types = if (preview) previewBlockTypes(liveTypes, access.items("previewCodes")) else liveTypes
            val all = event.text("claimMode") == "all"
            val getsAll = all && types.size > 1
            val claimedTypes = claims.map { it.text("codeType") }
            val available = if (claims.isNotEmpty() && all) types.filterNot { it in claimedTypes } else types
            val chosen = selected?.takeIf { it in available } ?: available.singleOrNull()
            val domain = event.flag("domainRestricted") && !x
            val mayClaim = claims.isEmpty() || (all && available.isNotEmpty())
            val instructions = event.text("claimInstructions")
            val identityLabel = if (x) "X handle" else "email address"
            if (mayClaim && !(result.flag("ok") && claims.isEmpty() && result.text("email").isNotBlank())) {
                when {
                    !session && domain -> {
                        Text("Enter your work email to get your code.")
                        val domains = event.items("allowedDomains").joinToString { it.asText() }
                        if (domains.isNotBlank()) Text("Eligible domains: $domains")
                        Field("Work email", email, { email = it })
                        if (available.size > 1 && !all) BlockChoices(event, available, chosen) { selected = it }
                        Operation("Email me a code", email.isNotBlank() && !event.flag("soldOut") && (all || chosen != null)) {
                            result = backend.mutate("claims:claimByDomainEmail",
                                args("slug" to slug, "email" to email.trim(), "codeType" to chosen?.takeUnless { all || it.isBlank() })).requireSuccess()
                        }
                        SignInPrompt("Prefer to claim directly? Sign in with your work email.")
                    }
                    !session -> {
                        Markdown(event.text("signInMessage"))
                        SignInPrompt("Sign in with the $identityLabel you registered with to claim your code.")
                    }
                    !backend.signedIn -> Loading("Connecting your account…")
                    else -> QueryContent(eligibility, { retry++ }) { status ->
                        when {
                            !status.flag("eligible") -> {
                                val message = when (status.text("reason")) {
                                    "unverified" -> "No verified email on your account. Verify the email you registered with."
                                    "no_x_account" -> syncStatus.ifBlank { "Sign in with the X account you registered with." }
                                    "wrong_domain" -> "Sign in with an eligible work email address."
                                    "not_found" -> "This event isn’t open for claims."
                                    else -> "You’re not on the list. Sign in with the $identityLabel you registered with."
                                }
                                MessageBox(message)
                                if (x) OutlinedButton({ retry++ }) { Text("Sync X account") }
                                TextButton({ nav.open(Route(Screen.Profile)) }) { Text("Manage account") }
                            }
                            event.flag("soldOut") && !preview -> MessageBox("All codes for this event have been claimed.")
                            status.field("cooldown").exists() -> {
                                val cooldown = status.field("cooldown")
                                val until = cooldown.number("eligibleAt")?.let(::date).orEmpty()
                                MessageBox("You’ve reached the claim limit for the past 60 days. You can claim again on $until.")
                            }
                            else -> {
                                val content = event.text("claimMessage")
                                val mustChoose = !getsAll && types.size > 1
                                val firstAction = claimInstructionAction(instructions, instructionsRead || status.flag("instructionsViewed"), mustChoose)
                                val selfEnrolling = event.flag("dynamic") || domain
                                val entries = status.count("entryCount")
                                val welcome = if (selfEnrolling) "You're in." else "You're on the list."
                                if (preview) MessageBox("Attendee preview: no code will be dispensed.")
                                if (entries > 1) Text("You can claim $entries codes at once.")
                                if (firstAction == ClaimInstructionAction.ReadBeforeChoosing) {
                                    if (content.isNotBlank()) Markdown(content)
                                    else Text("$welcome Before choosing your code, take a moment to read how to redeem it.")
                                    Button(onClick = { chooseReadOpen = true }) { Text("Read how to redeem") }
                                } else {
                                    val withInstructions = firstAction == ClaimInstructionAction.DispenseAndRead
                                    if ((withInstructions || instructions.isBlank()) && content.isNotBlank()) Markdown(content)
                                    else if (withInstructions) {
                                        Text("$welcome Your ${if (getsAll || entries > 1) "codes are" else "code is"} dispensed as soon as you open the redemption steps.")
                                    }
                                    if (mustChoose) BlockChoices(event, available, chosen, title = "Choose your code type") { selected = it }
                                    if (getsAll) Text("Claim one code from every available block.")
                                    val needsName = selfEnrolling && claims.isEmpty()
                                    if (needsName) Field("Your name", name, { name = it })
                                    Operation(
                                        when {
                                            withInstructions -> "Read how to redeem"
                                            entries > 1 -> "Dispense my $entries codes"
                                            getsAll -> "Dispense my codes"
                                            else -> "Dispense my code"
                                        },
                                        (!mustChoose || chosen != null) && (!needsName || name.isNotBlank()) &&
                                            (preview || !event.flag("unpublished")),
                                    ) {
                                        val claimed = if (preview) buildJsonObject {
                                            put("codes", buildJsonArray {
                                                val previewTypes = if (all) available else listOf(chosen.orEmpty())
                                                previewTypes.forEach { type ->
                                                    add(buildJsonObject {
                                                        put("code", "PREVIEW-CODE")
                                                        put("codeType", type)
                                                        put("creditAmount", event.field("codeTypeValues").text(blockKey(type)).ifBlank { event.text("creditAmount") })
                                                    })
                                                }
                                            })
                                        } else backend.mutate("claims:claim", args(
                                            "slug" to slug, "codeType" to chosen?.takeIf { mustChoose && it.isNotBlank() },
                                            "name" to name.trim().ifBlank { null }, "instructionsRead" to true.takeIf { withInstructions },
                                        )).requireSuccess()
                                        result = claimed
                                        if (withInstructions) dispensedInstructionCount = claimed.items("codes").size.coerceAtLeast(1)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (chooseReadOpen && instructions.isNotBlank()) {
                ClaimInstructionsDialog(
                    "How to redeem your code",
                    "Read these before choosing your code. You can copy them to keep for later.",
                    instructions,
                    onDismiss = { chooseReadOpen = false },
                ) {
                    Operation("Got it, choose my code") {
                        if (!preview) backend.mutate("claims:markInstructionsRead", args("slug" to slug)).requireSuccess()
                        instructionsRead = true
                        chooseReadOpen = false
                    }
                }
            }
            if (dispensedInstructionCount > 0 && instructions.isNotBlank()) {
                val plural = dispensedInstructionCount > 1
                val subject = if (plural) "codes" else "code"
                ClaimInstructionsDialog(
                    "How to redeem your $subject",
                    "Your ${if (plural) "codes are" else "code is"} dispensed. Follow these steps to use ${if (plural) "them" else "it"}; you can copy them to keep for later.",
                    instructions,
                    onDismiss = { dispensedInstructionCount = 0 },
                ) {
                    Button(onClick = { dispensedInstructionCount = 0 }) { Text("Got it, show my $subject") }
                }
            }
            val contact = event.text("contactEmail")
            if (contact.isNotBlank()) Markdown("[Contact the organizer](mailto:$contact)")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                TextButton({ nav.open(Route(Screen.EventQr, slug)) }) { Text("Show event QR") }
                ShareButton("Share event", "$WEB_URL/$slug")
            }
        }
    }
}

internal enum class ClaimInstructionAction { ReadBeforeChoosing, DispenseAndRead, Dispense }

internal fun previewBlockTypes(liveTypes: List<String>, previewCodes: List<JsonElement>): List<String> =
    previewCodes.map { it.text("codeType") }.filter(String::isNotBlank)
        .ifEmpty { liveTypes.ifEmpty { listOf("") } }

internal fun claimInstructionAction(instructions: String, read: Boolean, mustChoose: Boolean): ClaimInstructionAction =
    when {
        instructions.isBlank() || read -> ClaimInstructionAction.Dispense
        mustChoose -> ClaimInstructionAction.ReadBeforeChoosing
        else -> ClaimInstructionAction.DispenseAndRead
    }

@Composable
private fun ClaimInstructionsDialog(
    title: String,
    description: String,
    instructions: String,
    onDismiss: () -> Unit,
    confirm: @Composable () -> Unit,
) {
    val resolved = resolveInstructions(instructions)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.heightIn(max = 380.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(Space.md)) {
                Text(description)
                Text("Steps to redeem", style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface)
                Markdown(resolved)
                CopyButton("Copy instructions", resolved)
            }
        },
        confirmButton = confirm,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BlockChoices(event: JsonElement, types: List<String>, selected: String?, title: String = "Choose a code block", onSelect: (String) -> Unit) {
    Text(title, style = MaterialTheme.typography.titleMedium)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
        types.forEach { type ->
            val value = event.field("codeTypeValues").text(blockKey(type)).ifBlank { event.text("creditAmount") }
            Choice(listOf(type.ifBlank { "Default" }, value).filter { it.isNotBlank() }.joinToString(" · "),
                selected == type) { onSelect(type) }
        }
    }
}

@Composable
private fun EventQr(slug: String) {
    val nav = LocalNavigation.current
    val url = "$WEB_URL/$slug"
    var retry by remember { mutableStateOf(0) }
    val state by query("events:getBySlug", args("slug" to slug), retry = retry)
    Page {
        QueryContent(state, { retry++ }) { event ->
            if (!event.exists()) Heading("Event not found") else {
                Heading(event.text("name"), "Scan to claim")
                QrCode(url)
                Text(url)
                ShareButton("Share event", url)
                TextButton({ nav.open(Route(Screen.Event, slug)) }) { Text("Open event") }
            }
        }
    }
}

@Composable
private fun WalkUpClaim(token: String) {
    val backend = LocalBackend.current
    val receipts = LocalReceipts.current.receipts
    val receipt = receipts[token]
    var retry by remember { mutableStateOf(0) }
    val state by query("claims:getWalkUpToken", args("token" to token), enabled = receipt == null, retry = retry)
    var email by rememberSaveable { mutableStateOf("") }
    Page {
        if (receipt != null) TokenReceipt(receipt) else QueryContent(state, { retry++ }) { info ->
            Heading(info.text("eventName").ifBlank { "Walk-up claim" }, "Event credits")
            if (info.text("status") != "ready") MessageBox(terminalMessage(info.text("status"))) else {
                val label = if (info.text("identity") == "x") "X handle" else "Email address"
                Text("Enter your $label to claim your code.")
                info.number("expiresAt")?.let { Text("This is a one-time claim link.") }
                Field(label, email, { email = it })
                Operation("Claim code", enabled = email.isNotBlank()) {
                    receipts[token] = backend.mutate("claims:redeemWalkUpToken", args("token" to token, "email" to email.trim())).requireSuccess()
                }
            }
        }
    }
}

@Composable
private fun Pickup(token: String) {
    val backend = LocalBackend.current
    val receipts = LocalReceipts.current
    val receipt = receipts.receipts[token]
    var retry by remember { mutableStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(token, retry) {
        if (receipts.receipts[token] == null) {
            problem = null
            try {
                receipts.redeemPickup(token) {
                    backend.mutate("claims:redeemPickup", args("token" to token))
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                problem = error.displayMessage()
            }
        }
    }
    Page {
        if (receipt.flag("ok") && receipt != null) TokenReceipt(receipt) else {
            Heading("Pick up your code")
            when {
                receipt != null -> MessageBox(terminalMessage(receipt.text("reason")))
                problem != null -> MessageBox(problem.orEmpty(), "Retry") { retry++ }
                else -> Loading("Looking up your code…")
            }
        }
    }
}

@Composable
private fun TokenReceipt(receipt: JsonElement) {
    val nav = LocalNavigation.current
    Heading(receipt.text("eventName").ifBlank { "Your code" })
    Receipt(receipt.items("codes"), receipt.text("instructions"), receipt.text("emailedTo"))
    if (receipt.text("eventSlug").isNotBlank()) TextButton({ nav.open(Route(Screen.Event, receipt.text("eventSlug"))) }) { Text("View event") }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Receipt(codes: List<JsonElement>, instructions: String = "", emailedTo: String = "") {
    if (codes.isEmpty()) return
    SectionTitle(if (codes.size == 1) "Your code" else "Your codes")
    for (code in codes) {
        val value = code.text("code")
        val terms = code.field("terms")
        Panel {
            val event = code.field("event")
            val title = listOf(event.text("name"), code.text("codeType")).filter { it.isNotBlank() }.joinToString(" · ")
            if (title.isNotBlank()) Text(title, style = MaterialTheme.typography.titleMedium)
            val credit = code.text("creditAmount").ifBlank { event.text("creditAmount") }
            if (credit.isNotBlank()) Text(credit)
            PromoCode(value)
            code.number("expiresAt")?.let { Text("Expires ${date(it)}") }
            code.number("claimedAt")?.let { Text("Claimed ${date(it)}") }
            receiptTerms(terms)?.let { Text(it) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                CopyButton("Copy code", value, sensitive = true)
                ShareButton("Share code", value)
            }
            if (event.text("slug").isNotBlank()) {
                val nav = LocalNavigation.current
                TextButton({ nav.open(Route(Screen.Event, event.text("slug"))) }) { Text("View event") }
            }
        }
    }
    if (emailedTo.isNotBlank()) Text("A copy was emailed to $emailedTo.")
    if (instructions.isNotBlank()) Panel {
        Text("Redemption instructions", style = MaterialTheme.typography.titleMedium)
        Markdown(resolveInstructions(instructions))
    }
}

internal fun receiptTerms(terms: JsonElement?): String? {
    val months = terms.number("months")?.toInt() ?: 1
    val redemptions = terms.number("redemptions")?.toInt() ?: 1
    return when {
        months > 1 && redemptions > 1 -> "Redeemable $redemptions times, each for $months months"
        months > 1 -> "Applies for $months months"
        redemptions > 1 -> "Redeemable $redemptions times"
        else -> null
    }
}

@Composable
private fun MyCodes() {
    val signedIn = LocalBackend.current.signedIn
    val sessionId = LocalSessionId.current
    val context = LocalContext.current.applicationContext
    val cache = remember(context) { OfflineCodes(context) }
    var retry by remember { mutableStateOf(0) }
    val state by query("codes:mine", enabled = signedIn, retry = retry)
    val cached by key(sessionId) { produceState<JsonElement?>(null) {
        value = sessionId?.let { withContext(Dispatchers.IO) { cache.read(it) } }
    } }
    LaunchedEffect(state.value, sessionId) {
        val snapshot = state.value
        if (sessionId != null && snapshot != null) withContext(Dispatchers.IO) { cache.write(sessionId, snapshot) }
    }
    Page {
        Heading("My codes")
        when {
            sessionId == null -> SignInPrompt("Sign in to view your claimed codes.")
            state.value == null && cached.items().isNotEmpty() -> {
                Text("Showing your saved codes. Connect to refresh.")
                Receipt(cached.items())
            }
            !signedIn -> Loading("Connecting your account…")
            else -> QueryContent(state, { retry++ }) { codes ->
                if (codes.items().isEmpty()) MessageBox("No codes yet. Codes you claim at events will appear here.")
                else Receipt(codes.items())
            }
        }
    }
}

@Composable
private fun GetStarted() {
    val nav = LocalNavigation.current
    Page {
        Heading("Get started with Devin")
        Text("Redeem your event code and start using Devin.")
        Panel {
            Text("Redeem your code", style = MaterialTheme.typography.titleLarge)
            Markdown("1. Sign in at [app.devin.ai](https://app.devin.ai) with the account you want the credits on.\n2. Go to [Settings → Plans](https://app.devin.ai/settings/plans) and choose the plan your code is for.\n3. Enter your code at checkout before you confirm.")
            OutlinedButton({ nav.root(Screen.MyCodes) }) { Text("My codes") }
        }
        Panel {
            Text("Where to use Devin", style = MaterialTheme.typography.titleLarge)
            Markdown("**Devin:** The cloud agent for tasks that run in its own machine. [Devin intro](https://docs.devin.ai/get-started/devin-intro)\n\n**Devin CLI:** A local agent in your terminal. [CLI quickstart](https://docs.devin.ai/cli)\n\n**Devin Desktop:** An AI code editor with the same agent built in. [Install Desktop](https://docs.devin.ai/desktop/getting-started)")
            CopyButton("Copy CLI install command", "curl -fsSL https://cli.devin.ai/install.sh | bash")
        }
        Panel {
            Text("Tips for your first task", style = MaterialTheme.typography.titleLarge)
            Markdown("- **Start in Ask mode.** Plan the change first, then switch to Agent mode.\n- **Say what done looks like.** Give clear completion criteria.\n- **Keep tasks scoped.** Split big projects into steps Devin can finish and you can check.")
            Markdown("[Your first session](https://docs.devin.ai/get-started/first-run) · [Instructing Devin effectively](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively) · [Testing and recordings](https://docs.devin.ai/work-with-devin/testing-and-recordings)")
        }
    }
}

@Composable
private fun Legal(screen: Screen) {
    val privacy = screen == Screen.Privacy
    Page {
        Heading(screen.title, "Legal")
        Text(if (privacy) "Learn what Try Devin collects, why, and how it is used." else "Read the terms for accounts and promotional credit codes.")
        val path = if (privacy) "privacy" else "terms"
        Markdown("[Read the current ${screen.title.lowercase()} on trydevin.ai]($WEB_URL/$path)")
    }
}
