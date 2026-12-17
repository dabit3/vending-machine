package ai.trydevin.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.ConfirmationNumber
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.compose.material3.MaterialTheme
import com.clerk.api.Clerk
import com.clerk.api.network.serialization.ClerkResult
import com.clerk.api.session.Session
import com.clerk.api.ui.ClerkColors
import com.clerk.api.ui.ClerkDesign
import com.clerk.api.ui.ClerkTheme
import com.clerk.api.ui.ClerkTypography
import com.clerk.ui.auth.AuthView
import com.clerk.ui.userprofile.UserProfileView
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import dev.convex.android.ConvexClient
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement

internal data class Navigation(
    val open: (Route) -> Unit,
    val back: () -> Unit,
    val root: (Screen) -> Unit,
    val scan: () -> Unit,
)

internal val LocalNavigation = compositionLocalOf<Navigation> { error("Missing navigation") }
internal val LocalSignedIn = compositionLocalOf { false }
internal val LocalSessionId = compositionLocalOf<String?> { null }
internal val LocalReceipts = compositionLocalOf<ReceiptState> { error("Missing receipts") }

class ReceiptState : ViewModel() {
    val receipts = mutableStateMapOf<String, JsonElement>()
    private val pickupLock = Mutex()

    suspend fun redeemPickup(token: String, redeem: suspend () -> JsonElement) = viewModelScope.async {
        pickupLock.withLock {
            receipts[token] ?: redeem().also { receipts[token] = it }
        }
    }.await()
}

class MainActivity : ComponentActivity() {
    private val links = MutableStateFlow<Pair<Int, Route>?>(null)
    private val publicClient by lazy { ConvexClient(BuildConfig.CONVEX_URL) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) receiveLink(intent)
        if (!Clerk.isInitialized.value) Clerk.initialize(applicationContext, BuildConfig.CLERK_PUBLISHABLE_KEY)
        val preferences = getSharedPreferences("appearance", MODE_PRIVATE)
        val receipts = ViewModelProvider(this)[ReceiptState::class.java]
        setContent {
            var dark by rememberSaveable { mutableStateOf(preferences.getBoolean("dark", false)) }
            SideEffect {
                val style = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT) { dark }
                enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            }
            TryDevinTheme(dark) {
                TryDevinApp(publicClient, links, receipts, dark) {
                    dark = it
                    preferences.edit().putBoolean("dark", it).apply()
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        receiveLink(intent)
    }

    private fun receiveLink(intent: Intent) {
        if (intent.action != Intent.ACTION_VIEW) return
        val route = intent.dataString?.let(::tryDevinRoute) ?: return
        links.value = (links.value?.first?.plus(1) ?: 0) to route
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TryDevinApp(
    publicClient: ConvexClient,
    links: MutableStateFlow<Pair<Int, Route>?>,
    receipts: ReceiptState,
    dark: Boolean,
    setDark: (Boolean) -> Unit,
) {
    var stack by rememberSaveable { mutableStateOf(arrayListOf(Route(Screen.Home).saved())) }
    val route = Route.restore(stack.last())
    fun open(next: Route) {
        if (next != route) stack = ArrayList(stack + next.saved())
    }
    fun back() {
        if (stack.size > 1) stack = ArrayList(stack.dropLast(1))
    }
    fun root(screen: Screen) {
        stack = arrayListOf(Route(Screen.Home).saved()).apply {
            if (screen != Screen.Home) add(Route(screen).saved())
        }
    }
    val link by links.collectAsStateWithLifecycle()
    LaunchedEffect(link) {
        link?.let { (_, next) ->
            open(next)
            links.compareAndSet(link, null)
        }
    }
    BackHandler(stack.size > 1 && route.screen != Screen.SignIn) { back() }
    val session by Clerk.sessionFlow.collectAsStateWithLifecycle()
    val initialized by Clerk.isInitialized.collectAsStateWithLifecycle()
    val clerkError by Clerk.initializationError.collectAsStateWithLifecycle()
    val user by Clerk.userFlow.collectAsStateWithLifecycle()
    val sessionId = session?.takeIf { it.status == Session.SessionStatus.ACTIVE }?.id
    var connection by remember(sessionId) { mutableStateOf<Backend?>(null) }
    var authError by remember(sessionId) { mutableStateOf<String?>(null) }
    var retry by remember(sessionId) { mutableStateOf(0) }
    val anonymous = remember(publicClient) { Backend(publicClient) }
    val context = androidx.compose.ui.platform.LocalContext.current.applicationContext
    LaunchedEffect(sessionId, retry) {
        if (sessionId != null) {
            authError = null
            val auth = ClerkConvexAuth(sessionId)
            val client = sessionClient(auth)
            val result = client.loginFromCache()
            if (result.isFailure) {
                authError = result.exceptionOrNull()?.displayMessage()
            } else {
                connection = Backend(publicClient, client)
                try {
                    while (true) {
                        delay(35_000)
                        auth.refresh()
                    }
                } finally {
                    withContext(NonCancellable) { client.logout(context) }
                }
            }
        }
    }
    val offline = remember(context) { OfflineCodes(context) }
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    val clerkTheme = remember(colors, type) {
        ClerkTheme(colors = ClerkColors(
            primary = colors.primary,
            background = colors.background,
            input = colors.surface,
            danger = colors.error,
            foreground = colors.onBackground,
            mutedForeground = colors.onSurfaceVariant,
            primaryForeground = colors.onPrimary,
            inputForeground = colors.onSurface,
            neutral = colors.outlineVariant,
            border = colors.outline,
            ring = colors.tertiary,
            muted = colors.surfaceVariant,
        ), typography = ClerkTypography(
            displaySmall = type.displaySmall,
            headlineLarge = type.headlineLarge,
            headlineMedium = type.headlineMedium,
            headlineSmall = type.headlineSmall,
            titleMedium = type.titleMedium,
            titleSmall = type.titleSmall,
            bodyLarge = type.bodyLarge,
            bodyMedium = type.bodyMedium,
            bodySmall = type.bodySmall,
            labelMedium = type.labelMedium,
            labelSmall = type.labelSmall,
        ), design = ClerkDesign(borderRadius = 10.dp))
    }
    var menu by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { raw ->
            val next = tryDevinRoute(raw)
            if (next == null || next.screen == Screen.NotFound) notice = "That QR code doesn’t open a Try Devin page."
            else open(next)
        }
    }
    val nav = Navigation(::open, ::back, ::root) {
        scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("Scan a Try Devin QR code").setBeepEnabled(false))
    }

    CompositionLocalProvider(LocalNavigation provides nav, LocalBackend provides (connection ?: anonymous),
        LocalSignedIn provides (sessionId != null), LocalSessionId provides sessionId, LocalReceipts provides receipts) {
        val access by query("admins:accessLevel", enabled = connection != null)
        val admin = access.value.flag("hasEventAccess")
        val navColors = NavigationBarItemDefaults.colors(
            indicatorColor = colors.primaryContainer,
            selectedIconColor = colors.onPrimaryContainer,
            selectedTextColor = colors.onSurface,
            unselectedIconColor = colors.onSurfaceVariant,
            unselectedTextColor = colors.onSurfaceVariant,
        )
        Scaffold(
            containerColor = colors.background,
            topBar = {
                androidx.compose.foundation.layout.Column {
                    TopAppBar(
                        title = { Text(route.screen.title, style = type.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.background),
                        expandedHeight = 60.dp,
                        navigationIcon = {
                            if (stack.size > 1) IconButton(onClick = ::back) {
                                Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Go back")
                            } else {
                                Image(painterResource(if (dark) R.drawable.devin_white else R.drawable.devin_black),
                                    contentDescription = null, modifier = Modifier.padding(start = Space.lg).size(28.dp))
                            }
                        },
                        actions = {
                            IconButton(onClick = { menu = true }) {
                                Icon(Icons.Outlined.AccountCircle, "Profile menu")
                            }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false },
                                modifier = Modifier.width(280.dp), shape = ControlShape) {
                                if (sessionId != null) {
                                    user?.primaryEmailAddress?.emailAddress?.let { email ->
                                        Text(email, style = type.bodyMedium, color = colors.onSurfaceVariant,
                                            modifier = Modifier.padding(horizontal = Space.lg, vertical = Space.md))
                                        HorizontalDivider(color = colors.outlineVariant)
                                    }
                                    DropdownMenuItem(text = { Text("Manage account", style = type.bodyMedium) }, onClick = {
                                        menu = false
                                        open(Route(Screen.Profile))
                                    })
                                } else DropdownMenuItem(text = { Text("Sign in or create an account", style = type.bodyMedium) }, onClick = {
                                    menu = false
                                    open(Route(Screen.SignIn))
                                })
                                DropdownMenuItem(text = { Text(if (dark) "Light theme" else "Dark theme", style = type.bodyMedium) }, onClick = {
                                    menu = false
                                    setDark(!dark)
                                })
                                if (sessionId != null) DropdownMenuItem(text = { Text("Sign out", style = type.bodyMedium) }, onClick = {
                                    menu = false
                                    scope.launch {
                                        when (Clerk.auth.signOut()) {
                                            is ClerkResult.Success -> { offline.clear(); receipts.receipts.clear(); root(Screen.Home) }
                                            is ClerkResult.Failure -> notice = "Couldn’t sign out. Please try again."
                                        }
                                    }
                                })
                            }
                        },
                    )
                    HorizontalDivider(color = colors.outlineVariant)
                }
            },
            bottomBar = {
                if (route.screen !in setOf(Screen.SignIn, Screen.Profile)) androidx.compose.foundation.layout.Column {
                    HorizontalDivider(color = colors.outlineVariant)
                    NavigationBar(containerColor = colors.surface, tonalElevation = 0.dp) {
                        NavigationBarItem(route.screen == Screen.Home, { root(Screen.Home) },
                            { Icon(Icons.Outlined.Home, null) }, label = { Text("Home") }, colors = navColors)
                        NavigationBarItem(route.screen == Screen.MyCodes, { root(Screen.MyCodes) },
                            { Icon(Icons.Outlined.ConfirmationNumber, null) }, label = { Text("My codes") }, colors = navColors)
                        NavigationBarItem(false, nav.scan, { Icon(Icons.Outlined.QrCodeScanner, null) }, label = { Text("Scan QR") }, colors = navColors)
                        if (admin) NavigationBarItem(route.screen in adminScreens, { root(Screen.Admin) },
                            { Icon(Icons.Outlined.Settings, null) }, label = { Text("Control room") }, colors = navColors)
                    }
                }
            },
        ) { padding ->
            androidx.compose.foundation.layout.Column(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding)) {
                notice?.let { MessageBox(it, "Dismiss") { notice = null } }
                authError?.let { MessageBox(it, "Retry") { retry++ } }
                key(route) {
                    when (route.screen) {
                        Screen.SignIn -> when {
                            !initialized && clerkError != null -> Page {
                                Heading("Sign in to Try Devin")
                                MessageBox("Couldn’t load sign-in. Check your connection and try again.", "Retry") { Clerk.reinitialize() }
                            }
                            !initialized -> Page {
                                Heading("Sign in to Try Devin")
                                Loading("Connecting to sign-in…")
                            }
                            else -> {
                                LaunchedEffect(sessionId) { if (sessionId != null) back() }
                                AuthView(modifier = Modifier.weight(1f), clerkTheme = clerkTheme)
                            }
                        }
                        Screen.Profile -> if (sessionId != null) UserProfileView(clerkTheme = clerkTheme, onDismiss = ::back) else Page { SignInPrompt() }
                        in adminScreens -> AdminRoute(route)
                        else -> AttendeeRoute(route)
                    }
                }
            }
        }
    }
}

internal val adminScreens = setOf(Screen.Admin, Screen.EditEvent, Screen.NewEvent, Screen.WalkUpAdmin,
    Screen.Admins, Screen.Blacklist, Screen.CodeLibrary, Screen.NewBatch, Screen.Batch)
