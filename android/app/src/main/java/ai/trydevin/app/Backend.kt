package ai.trydevin.app

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import com.clerk.api.Clerk
import com.clerk.api.network.serialization.ClerkResult
import com.clerk.api.session.GetTokenOptions
import dev.convex.android.AuthProvider
import dev.convex.android.ConvexClient
import dev.convex.android.ConvexClientWithAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

internal typealias Args = Map<String, Any?>

internal class ClerkConvexAuth(private val sessionId: String) : AuthProvider<String> {
    private var callback: ((String?) -> Unit)? = null

    private suspend fun token(force: Boolean): Result<String> {
        if (Clerk.session?.id != sessionId) return Result.failure(IllegalStateException("Sign in again to continue."))
        return when (val result = Clerk.auth.getToken(GetTokenOptions(template = "convex", skipCache = force))) {
            is ClerkResult.Success -> Result.success(result.value)
            is ClerkResult.Failure -> Result.failure(IllegalStateException("Couldn’t connect your Try Devin account."))
        }
    }

    override suspend fun login(context: Context, onIdToken: (String?) -> Unit) = loginFromCache(onIdToken)

    override suspend fun loginFromCache(onIdToken: (String?) -> Unit): Result<String> {
        callback = onIdToken
        return token(false)
    }

    suspend fun refresh() {
        if (Clerk.session?.id != sessionId) callback?.invoke(null)
        else token(true).getOrNull()?.let { callback?.invoke(it) }
    }

    override suspend fun logout(context: Context): Result<Void?> {
        callback = null
        return Result.success(null)
    }

    override fun extractIdToken(authResult: String) = authResult
}

internal class Backend(
    private val publicClient: ConvexClient,
    private val authenticatedClient: ConvexClient? = null,
) {
    val signedIn = authenticatedClient != null
    private val client get() = authenticatedClient ?: publicClient

    fun query(name: String, args: Args) = client.subscribe<JsonElement>(name, args)
    suspend fun mutate(name: String, args: Args = emptyMap()) = client.mutation<JsonElement>(name, args)
    suspend fun action(name: String, args: Args = emptyMap()) = client.action<JsonElement>(name, args)

    suspend fun collectPages(name: String, args: Args): List<JsonElement> = buildList {
        var cursor: String? = null
        do {
            val page = withTimeout(15_000) { query(name, args + pageArgs(cursor, 100.0)).first().getOrThrow() }
            addAll(page.items("page"))
            val next = page.text("continueCursor").ifBlank { null }
            check(page.flag("isDone") || (next != null && next != cursor)) { "The export could not advance to the next page." }
            cursor = next
        } while (!page.flag("isDone"))
    }
}

internal fun sessionClient(provider: ClerkConvexAuth) = ConvexClientWithAuth(BuildConfig.CONVEX_URL, provider)

internal val LocalBackend = compositionLocalOf<Backend> { error("Missing Try Devin backend") }

internal data class QueryState(val value: JsonElement? = null, val error: String? = null) {
    val loading get() = value == null && error == null
}

@Composable
internal fun query(name: String, args: Args = emptyMap(), enabled: Boolean = true, retry: Int = 0): State<QueryState> {
    val backend = LocalBackend.current
    return key(backend, name, args, enabled, retry) { produceState(QueryState()) {
        if (enabled) {
            val timeout = launch {
                delay(12_000)
                if (value.loading) value = QueryState(error = "Couldn’t connect to Try Devin. Check your connection and retry.")
            }
            try {
                backend.query(name, args).collect { result ->
                    timeout.cancel()
                    value = result.fold(
                        onSuccess = { QueryState(value = it) },
                        onFailure = { QueryState(error = it.displayMessage()) },
                    )
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                value = QueryState(error = error.displayMessage())
            } finally {
                timeout.cancel()
            }
        }
    } }
}

internal fun Throwable.displayMessage(): String =
    message?.substringAfter("Uncaught ConvexError: ")?.substringAfter("Uncaught Error: ")
        ?.substringBefore("\n")?.takeIf { it.isNotBlank() }
        ?: "Something went wrong. Please try again."

internal fun JsonElement?.field(key: String) = (this as? JsonObject)?.get(key)
internal fun JsonElement?.text(key: String) = field(key).asText()
internal fun JsonElement?.asText() = (this as? JsonPrimitive)?.contentOrNull.orEmpty()
internal fun JsonElement?.flag(key: String) = (field(key) as? JsonPrimitive)?.booleanOrNull == true
internal fun JsonElement?.number(key: String) = (field(key) as? JsonPrimitive)?.doubleOrNull
internal fun JsonElement?.items() = (this as? JsonArray)?.toList().orEmpty()
internal fun JsonElement?.items(key: String) = field(key).items()
internal fun JsonElement?.exists() = this != null && this != JsonNull
internal fun JsonElement?.errorText() = text("error").ifBlank { text("message") }

internal fun args(vararg fields: Pair<String, Any?>): Args =
    fields.filterNot { it.second == null }.toMap()

internal fun pageArgs(cursor: String?, size: Double = 25.0): Args =
    mapOf("paginationOpts" to mapOf("cursor" to cursor, "numItems" to size))
