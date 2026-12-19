package ai.trydevin.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.PersistableBundle
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button as MaterialButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton as MaterialOutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton as MaterialTextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
internal fun Button(
    onClick: () -> Unit, enabled: Boolean = true, modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit,
) = MaterialButton(onClick, modifier.defaultMinSize(minHeight = 48.dp), enabled, shape = ControlShape,
    contentPadding = PaddingValues(horizontal = Space.lg, vertical = Space.sm), content = content)

@Composable
internal fun OutlinedButton(
    onClick: () -> Unit, enabled: Boolean = true, modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit,
) = MaterialOutlinedButton(onClick, modifier.defaultMinSize(minHeight = 48.dp), enabled, shape = ControlShape,
    colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
    border = BorderStroke(1.dp, if (enabled) MaterialTheme.colorScheme.outline else MaterialTheme.colorScheme.outlineVariant),
    contentPadding = PaddingValues(horizontal = Space.lg, vertical = Space.sm), content = content)

@Composable
internal fun TextButton(onClick: () -> Unit, content: @Composable RowScope.() -> Unit) =
    MaterialTextButton(onClick, Modifier.defaultMinSize(minHeight = 48.dp), shape = ControlShape,
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.tertiary), content = content)

@Composable
internal fun Page(content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
            .imePadding().verticalScroll(rememberScrollState())
            .padding(horizontal = Space.lg, vertical = Space.xl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 640.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Space.lg), content = content)
    }
}

@Composable
internal fun Heading(text: String, eyebrow: String? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.sm)) {
        eyebrow?.let { Text(it.uppercase(Locale.ROOT), style = EyebrowStyle,
            color = MaterialTheme.colorScheme.tertiary) }
        Text(text, style = MaterialTheme.typography.headlineLarge)
    }
}

@Composable
internal fun SectionTitle(text: String) {
    Text(text, style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = Space.sm))
}

@Composable
internal fun Panel(content: @Composable ColumnScope.() -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = MaterialTheme.shapes.large, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(Space.lg), verticalArrangement = Arrangement.spacedBy(Space.md), content = content)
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
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
        shape = ControlShape, singleLine = !multiline, minLines = if (multiline) 3 else 1,
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.tertiary,
            focusedLabelColor = MaterialTheme.colorScheme.tertiary,
            cursorColor = MaterialTheme.colorScheme.tertiary,
            focusedContainerColor = MaterialTheme.colorScheme.surface,
            unfocusedContainerColor = MaterialTheme.colorScheme.surface,
        ))
}

@Composable
internal fun Choice(label: String, selected: Boolean, onClick: () -> Unit) {
    MaterialOutlinedButton(
        onClick, Modifier.defaultMinSize(minHeight = 48.dp).semantics { this.selected = selected }, shape = ControlShape,
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
            contentColor = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
        ),
        border = BorderStroke(1.dp, if (selected) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.outline),
        contentPadding = PaddingValues(horizontal = Space.md, vertical = Space.xs),
    ) { Text(label, style = MaterialTheme.typography.titleSmall, textAlign = TextAlign.Center) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun <T> Segments(options: List<T>, selected: T, label: (T) -> String, onSelect: (T) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val shape = MaterialTheme.shapes.small
    FlowRow(
        modifier = Modifier.fillMaxWidth().clip(ControlShape).background(colors.surfaceVariant)
            .selectableGroup().padding(Space.xs),
        horizontalArrangement = Arrangement.spacedBy(Space.xs),
        verticalArrangement = Arrangement.spacedBy(Space.xs),
    ) {
        options.forEach { option ->
            val active = selected == option
            Box(
                modifier = Modifier.clip(shape)
                    .background(if (active) colors.primaryContainer else Color.Transparent)
                    .selectable(active, role = Role.Tab, onClick = { onSelect(option) })
                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    .padding(horizontal = Space.md, vertical = Space.xs),
                contentAlignment = Alignment.Center,
            ) {
                Text(label(option), style = MaterialTheme.typography.titleSmall, textAlign = TextAlign.Center,
                    color = if (active) colors.onPrimaryContainer else colors.onSurfaceVariant)
            }
        }
    }
}

@Composable
internal fun PromoCode(value: String, prominent: Boolean = true) {
    val preferredStyle = (if (prominent) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleMedium)
        .copy(fontFamily = CodeFont, fontWeight = FontWeight.Medium, letterSpacing = 0.sp)
    val minimum = minOf(preferredStyle.fontSize.value, 16f).sp
    val measurer = rememberTextMeasurer()
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val fits = !measurer.measure(value, style = preferredStyle.copy(fontSize = minimum), softWrap = false,
            maxLines = 1, constraints = Constraints(maxWidth = constraints.maxWidth)).hasVisualOverflow
        if (fits) {
            Text(value, Modifier.fillMaxWidth(), style = preferredStyle, maxLines = 1, softWrap = false,
                autoSize = TextAutoSize.StepBased(minimum, preferredStyle.fontSize, 0.5.sp))
        } else {
            Text(value, Modifier.horizontalScroll(rememberScrollState()), style = preferredStyle.copy(fontSize = minimum),
                maxLines = 1, softWrap = false)
        }
    }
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
