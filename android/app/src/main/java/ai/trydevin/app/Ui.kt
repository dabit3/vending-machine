package ai.trydevin.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.PersistableBundle
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.MultiFormatWriter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
internal fun TryDevinTheme(dark: Boolean, content: @Composable () -> Unit) {
    val colors = if (dark) darkColorScheme(
        primary = Color(0xFF9DB7FF), onPrimary = Color(0xFF10244D),
        primaryContainer = Color(0xFF23365C), onPrimaryContainer = Color(0xFFE1EAFF),
        background = Color(0xFF161616), onBackground = Color(0xFFEDEDED),
        surface = Color(0xFF1C1C1C), onSurface = Color(0xFFEDEDED),
        surfaceVariant = Color(0xFF282828), onSurfaceVariant = Color(0xFFB9B9B9),
        surfaceContainer = Color(0xFF232323),
    ) else lightColorScheme(
        primary = Color(0xFF2D60CF), onPrimary = Color.White,
        primaryContainer = Color(0xFFE0E9FF), onPrimaryContainer = Color(0xFF142B5C),
        background = Color(0xFFFAFAFA), onBackground = Color(0xFF202020),
        surface = Color.White, onSurface = Color(0xFF202020),
        surfaceVariant = Color(0xFFF1F1F1), onSurfaceVariant = Color(0xFF5E5E5E),
        surfaceContainer = Color(0xFFF0F0F0),
    )
    MaterialTheme(colorScheme = colors, content = content)
}

@Composable
internal fun Page(content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
            .imePadding().verticalScroll(rememberScrollState()).padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 640.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp), content = content)
    }
}

@Composable
internal fun Heading(text: String, eyebrow: String? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        eyebrow?.let { Text(it.uppercase(Locale.ROOT), style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary) }
        Text(text, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
internal fun Panel(content: @Composable ColumnScope.() -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
        modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
}

@Composable
internal fun Loading(message: String = "Loading…") {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
        Text(message)
    }
}

@Composable
internal fun MessageBox(text: String, button: String? = null, onClick: () -> Unit = {}) {
    Panel {
        Text(text)
        if (button != null) TextButton(onClick = onClick) { Text(button) }
    }
}

@Composable
internal fun SignInPrompt(text: String = "Sign in to continue.") {
    val nav = LocalNavigation.current
    Panel {
        Text(text)
        Button(onClick = { nav.open(Route(Screen.SignIn)) }) { Text("Sign in") }
    }
}

@Composable
internal fun Field(label: String, value: String, onChange: (String) -> Unit, multiline: Boolean = false) {
    OutlinedTextField(value, onChange, Modifier.fillMaxWidth(), label = { Text(label) },
        singleLine = !multiline, minLines = if (multiline) 3 else 1)
}

@Composable
internal fun Choice(label: String, selected: Boolean, onClick: () -> Unit) {
    if (selected) Button(onClick, contentPadding = PaddingValues(horizontal = 14.dp)) { Text(label) }
    else OutlinedButton(onClick, contentPadding = PaddingValues(horizontal = 14.dp)) { Text(label) }
}

@Composable
internal fun QueryContent(state: QueryState, retry: () -> Unit, content: @Composable (JsonElement) -> Unit) {
    when {
        state.error != null -> MessageBox(state.error, "Retry", retry)
        state.value != null -> content(state.value)
        else -> Loading()
    }
}

@Composable
internal fun Operation(
    label: String,
    enabled: Boolean = true,
    confirmation: String? = null,
    secondary: Boolean = false,
    operation: suspend () -> Unit,
) {
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    fun perform() {
        busy = true
        error = null
        scope.launch {
            try { operation() }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) { error = failure.displayMessage() }
            finally { busy = false }
        }
    }
    val click = { if (confirmation == null) perform() else confirm = true }
    val caption = if (busy) "Working…" else label
    if (secondary) OutlinedButton(onClick = click, enabled = enabled && !busy) { Text(caption) }
    else Button(onClick = click, enabled = enabled && !busy) { Text(caption) }
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false }, title = { Text(label) },
        text = { Text(confirmation.orEmpty()) },
        confirmButton = { TextButton(onClick = { confirm = false; perform() }) { Text("Confirm") } },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Cancel") } },
    )
}

internal fun JsonElement.requireSuccess(): JsonElement {
    if (field("ok").exists() && !flag("ok")) {
        throw IllegalArgumentException(errorText().ifBlank { terminalMessage(text("reason")) })
    }
    return this
}

internal fun terminalMessage(reason: String) = when (reason) {
    "used" -> "This link has already been used."
    "expired" -> "This link has expired. Ask the organizer for a new one."
    "revoked" -> "This link is no longer active."
    "out_of_stock", "sold_out" -> "No codes are available right now."
    "invalid" -> "This link is invalid. Check the link or contact your organizer."
    else -> "Couldn’t complete the request. Please try again."
}

internal fun date(value: Double): String = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.getDefault())
    .withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(value.toLong()))

private fun copy(context: Context, label: String, value: String, sensitive: Boolean) {
    val clip = ClipData.newPlainText(label, value)
    if (sensitive) clip.description.extras = PersistableBundle().apply {
        putBoolean("android.content.extra.IS_SENSITIVE", true)
    }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
}

@Composable
internal fun CopyButton(label: String, value: String, sensitive: Boolean = false) {
    val context = LocalContext.current
    OutlinedButton(onClick = { copy(context, label, value, sensitive) }) { Text(label) }
}

@Composable
internal fun ShareButton(label: String, value: String) {
    val context = LocalContext.current
    OutlinedButton(onClick = {
        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, value)
        }, label))
    }) { Text(label) }
}

@Composable
internal fun QrCode(value: String) {
    val image = remember(value) {
        val matrix = MultiFormatWriter().encode(value, BarcodeFormat.QR_CODE, 420, 420)
        val pixels = IntArray(matrix.width * matrix.height) { index ->
            if (matrix[index % matrix.width, index / matrix.width]) android.graphics.Color.BLACK
            else android.graphics.Color.WHITE
        }
        Bitmap.createBitmap(pixels, matrix.width, matrix.height, Bitmap.Config.ARGB_8888).asImageBitmap()
    }
    Image(image, contentDescription = "Shareable QR code", modifier = Modifier.size(256.dp))
}
