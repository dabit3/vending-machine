package ai.trydevin.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement

@Composable
internal fun WalkUpAdmin(value: String) {
    val byId = value.startsWith("id:")
    var retry by remember { mutableStateOf(0) }
    val id = value.removePrefix("id:")
    val gateArgs = if (byId) args("eventId" to id) else args("slug" to value)
    val gate by query(if (byId) "admins:canManageEvent" else "admins:canManageEventBySlug", gateArgs, retry = retry)
    val byIdState by query("events:get", args("id" to id), enabled = byId && gate.value.flag("allowed"), retry = retry)
    val slug = if (byId) byIdState.value.text("slug") else value
    val eventState by query("events:getBySlugForAdmin", args("slug" to slug),
        enabled = gate.value.flag("allowed") && slug.isNotBlank(), retry = retry)
    QueryContent(gate, { retry++ }) { access ->
        if (!access.flag("allowed")) {
            Heading(if (access.flag("invalidId") || access.flag("notFound")) "Event not found" else "Access restricted")
        } else if (byId && slug.isBlank()) {
            QueryContent(byIdState, { retry++ }) { Heading("Event not found") }
        } else QueryContent(eventState, { retry++ }) { event ->
            if (event.exists()) Dispenser(event) else Heading("Event not found")
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Dispenser(event: JsonElement) {
    val backend = LocalBackend.current
    val id = event.text("_id")
    val all = event.text("claimMode") == "all"
    val types = event.items("codeTypes").map { it.asText() }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val chosen = selected?.takeIf { it in types } ?: types.singleOrNull()
    val codeType = chosen?.takeUnless { all || it.isBlank() }
    var email by rememberSaveable { mutableStateOf("") }
    var token by rememberSaveable { mutableStateOf("") }
    var expiresAt by rememberSaveable { mutableStateOf(0L) }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    var receipt by remember { mutableStateOf<JsonElement?>(null) }
    var retry by remember { mutableStateOf(0) }
    val status by query("claims:getWalkUpTokenStatus", args("token" to token), enabled = token.isNotBlank(), retry = retry)
    val active = token.isNotBlank() && now < expiresAt && (status.value == null || status.value.text("status") == "active")
    LaunchedEffect(token) {
        if (token.isNotBlank()) while (true) {
            now = System.currentTimeMillis()
            if (now >= expiresAt) break
            delay(1_000)
        }
    }
    Heading(event.text("name"), "Walk-up dispenser")
    Text("Dispense directly to an attendee or show a one-time QR code.")
    if (event.flag("soldOut")) MessageBox("There are no unclaimed codes available.")
    if (!all && types.size > 1) BlockChoices(event, types, chosen) { selected = it }
    if (all) Text("This event dispenses one code per available block.")
    val ready = !event.flag("soldOut") && (all || chosen != null)
    Panel {
        Text("Self-claim QR", style = MaterialTheme.typography.titleMedium)
        Operation(if (active) "Replace QR code" else "Generate QR code", ready,
            confirmation = "Invalidate the previous QR and create a new one?".takeIf { active }) {
            val result = backend.mutate("claims:createWalkUpToken", args(
                "eventId" to id, "codeType" to codeType, "replaceToken" to token.ifBlank { null },
            )).requireSuccess()
            expiresAt = result.number("expiresAt")?.toLong() ?: 0L
            now = System.currentTimeMillis()
            token = result.text("token")
        }
        if (active) {
            val url = "$WEB_URL/claim/$token"
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { QrCode(url) }
            val remaining = ((expiresAt - now) / 1_000).coerceAtLeast(0)
            Text("Expires in ${remaining / 60}:${(remaining % 60).toString().padStart(2, '0')}")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Space.sm), verticalArrangement = Arrangement.spacedBy(Space.xs)) {
                ShareButton("Share claim link", url)
                Operation("Revoke QR", secondary = true, confirmation = "Disable this one-time claim QR code?") {
                    backend.mutate("claims:revokeWalkUpToken", args("token" to token)).requireSuccess()
                }
            }
        } else if (token.isNotBlank()) {
            val state = status.value.text("status").takeIf { it.isNotBlank() && it != "active" } ?: "expired"
            Text("QR status: $state")
            status.value.text("claimedBy").takeIf(String::isNotBlank)?.let { Text("Claimed by $it") }
        }
        status.error?.let { MessageBox(it, "Retry") { retry++ } }
    }
    Panel {
        Text("Dispense directly", style = MaterialTheme.typography.titleMedium)
        Field(if (event.text("identity") == "x") "X handle" else "Email address", email, { email = it })
        Operation("Dispense code", email.isNotBlank() && (ready || types.size < 2),
            confirmation = "Dispense this event’s code to ${email.trim()}?") {
            receipt = backend.mutate("claims:walkUpDispense", args(
                "eventId" to id, "email" to email.trim(), "codeType" to codeType,
            )).requireSuccess()
            email = ""
        }
    }
    receipt?.let { result ->
        if (result.flag("alreadyClaimed")) Text("This attendee already claimed a code.")
        Receipt(result.items("codes"), emailedTo = result.text("emailedTo"))
        val pickup = result.text("pickupToken")
        if (pickup.isNotBlank()) Panel {
            Text("Attendee pickup QR", style = MaterialTheme.typography.titleMedium)
            val url = "$WEB_URL/pickup/$pickup"
            QrCode(url)
            ShareButton("Share pickup link", url)
        }
    }
}
