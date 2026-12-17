package ai.trydevin.app

import java.net.URI

internal const val WEB_URL = "https://trydevin.ai"

internal enum class Screen(val title: String) {
    Home("Try Devin"), SignIn("Sign in"), Profile("Manage account"), Event("Event"),
    EventQr("Event QR code"), WalkUpClaim("Walk-up claim"), Pickup("Pick up your code"),
    MyCodes("My codes"), GetStarted("Get started with Devin"), Admin("Control room"),
    EditEvent("Manage event"), NewEvent("New event"), WalkUpAdmin("Walk-up dispenser"),
    Admins("System admins"), Blacklist("Email blacklist"), CodeLibrary("Code library"),
    NewBatch("Generate Stripe codes"), Batch("Stripe batch"), Privacy("Privacy policy"),
    Terms("Terms of service"), NotFound("Page not found"),
}

internal data class Route(val screen: Screen, val value: String = "") {
    fun saved() = "${screen.name}|$value"

    companion object {
        fun restore(saved: String) = Route(Screen.valueOf(saved.substringBefore('|')), saved.substringAfter('|'))
    }
}

internal fun tryDevinRoute(value: String): Route? {
    val raw = value.trim()
    val uri = try { URI(raw) } catch (_: IllegalArgumentException) { return null }
    catch (_: java.net.URISyntaxException) { return null }
    if (!uri.scheme.equals("https", ignoreCase = true) ||
        !uri.host.equals("trydevin.ai", ignoreCase = true) ||
        uri.userInfo != null || (uri.port != -1 && uri.port != 443)
    ) return null
    val parts = uri.path.trim('/').split('/').filter(String::isNotEmpty)
    val first = parts.getOrNull(0).orEmpty()
    val second = parts.getOrNull(1).orEmpty()
    return when {
        parts.isEmpty() -> Route(Screen.Home)
        first == "sign-in" || first == "sign-up" -> Route(Screen.SignIn)
        first == "my-codes" && parts.size == 1 -> Route(Screen.MyCodes)
        first == "get-started" && parts.size == 1 -> Route(Screen.GetStarted)
        first == "privacy" && parts.size == 1 -> Route(Screen.Privacy)
        first == "terms" && parts.size == 1 -> Route(Screen.Terms)
        first == "claim" && parts.size == 2 -> Route(Screen.WalkUpClaim, second)
        first == "pickup" && parts.size == 2 -> Route(Screen.Pickup, second)
        first == "wu" && parts.size == 2 -> Route(Screen.WalkUpAdmin, second)
        first == "admin" -> when {
            parts.size == 1 -> Route(Screen.Admin)
            second == "admins" && parts.size == 2 -> Route(Screen.Admins)
            second == "blacklist" && parts.size == 2 -> Route(Screen.Blacklist)
            second == "codes" && parts.size == 2 -> Route(Screen.CodeLibrary)
            second == "codes" && parts.getOrNull(2) == "new" && parts.size == 3 -> Route(Screen.NewBatch)
            second == "events" && parts.getOrNull(2) == "new" && parts.size == 3 -> Route(Screen.NewEvent)
            second == "events" && parts.size == 3 -> Route(Screen.EditEvent, parts[2])
            second == "events" && parts.getOrNull(3) == "walkup" && parts.size == 4 -> Route(Screen.WalkUpAdmin, "id:${parts[2]}")
            else -> Route(Screen.NotFound)
        }
        parts.size == 2 && second == "qr" && validSlug(first) -> Route(Screen.EventQr, first)
        parts.size == 1 && validSlug(first) -> Route(Screen.Event, first)
        else -> Route(Screen.NotFound)
    }
}

internal fun validSlug(value: String) = value.matches(Regex("[a-zA-Z0-9][a-zA-Z0-9-]{0,199}"))
