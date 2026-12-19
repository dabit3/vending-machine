package ai.trydevin.app

import android.util.Xml
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.xmlpull.v1.XmlPullParser
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.Locale
import java.util.zip.ZipInputStream

private const val MAX_IMPORT_BYTES = 16 * 1024 * 1024
private const val XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

@Composable
internal fun ImportCsv(xHandles: Boolean, onRows: (List<String>) -> Unit, codes: Boolean = false, keepDuplicates: Boolean = false) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var notice by remember { mutableStateOf("") }
    var error by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            loading = true
            try {
                val result = withContext(Dispatchers.IO) {
                    val source = context.contentResolver.openInputStream(uri) ?: error("Couldn’t open the selected file.")
                    source.use {
                        val content = it.readLimited(MAX_IMPORT_BYTES)
                        val sheets = if (content.size >= 2 && content[0] == 0x50.toByte() && content[1] == 0x4b.toByte()) {
                            excelSheets(content.inputStream(), firstOnly = codes)
                        } else listOf(csvRows(content.toString(Charsets.UTF_8).removePrefix("\uFEFF")))
                        val entries = sheets.flatMap { rows -> extractImport(rows, xHandles, codes, keepDuplicates) }
                        if (keepDuplicates && !codes) entries else entries.distinct()
                    }
                }
                error = result.isEmpty()
                notice = if (error) "No matching entries found in the file." else "${result.size} entries loaded."
                if (!error) onRows(result)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = true
                notice = failure.displayMessage()
            } finally {
                loading = false
            }
        }
    }
    OutlinedButton(onClick = { picker.launch(arrayOf("text/*", XLSX, "application/csv", "application/octet-stream")) },
        enabled = !loading) { Text(if (loading) "Reading file…" else "Import CSV / XLSX") }
    if (notice.isNotBlank()) Text(notice, color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
}

@Composable
internal fun ExportCsv(filename: String, label: String, rows: List<List<String>>) {
    ExportCsv(filename, label) { rows }
}

@Composable
internal fun ExportCsv(filename: String, label: String, rows: suspend () -> List<List<String>>) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        if (uri != null) scope.launch {
            busy = true
            try {
                val data = rows()
                withContext(Dispatchers.IO) {
                    val stream = context.contentResolver.openOutputStream(uri) ?: error("Couldn’t open the selected location.")
                    stream.bufferedWriter().use { writer -> writer.write(csvText(data)) }
                }
                message = "CSV exported."
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                message = failure.displayMessage()
            } finally { busy = false }
        }
    }
    OutlinedButton({ save.launch(filename) }, enabled = !busy) { Text(if (busy) "Exporting…" else label) }
    if (message.isNotBlank()) Text(message)
}

internal fun csvText(rows: List<List<String>>) = rows.joinToString("\r\n") { row ->
    row.joinToString(",") { value ->
        val safe = if (value.firstOrNull() in listOf('=', '+', '-', '@', '\t', '\r')) "'$value" else value
        "\"${safe.replace("\"", "\"\"")}\""
    }
}

internal fun csvRows(text: String): List<List<String>> {
    val rows = mutableListOf<List<String>>()
    var row = mutableListOf<String>()
    val field = StringBuilder()
    var quoted = false
    var i = 0
    fun endField() { row.add(field.toString()); field.clear() }
    fun endRow() { endField(); if (row.any(String::isNotBlank)) rows.add(row); row = mutableListOf() }
    while (i < text.length) {
        val character = text[i++]
        if (quoted) {
            if (character != '"') field.append(character)
            else if (text.getOrNull(i) == '"') { field.append('"'); i++ } else quoted = false
        } else when (character) {
            '"' -> quoted = true
            ',' -> endField()
            '\r', '\n' -> {
                if (character == '\r' && text.getOrNull(i) == '\n') i++
                endRow()
            }
            else -> field.append(character)
        }
    }
    endRow()
    return rows
}

internal fun extractImport(rows: List<List<String>>, xHandles: Boolean, codes: Boolean, keepDuplicates: Boolean = false): List<String> {
    if (rows.isEmpty()) return emptyList()
    if (codes) {
        val header = rows.first().indexOfFirst { it.trim().matches(Regex("[\\w\\s]*codes?", RegexOption.IGNORE_CASE)) }
        return rows.drop(if (header < 0) 0 else 1).mapNotNull { row ->
            row.getOrNull(header.coerceAtLeast(0))?.trim()?.ifBlank { null }
        }.distinct()
    }
    if (!xHandles) {
        val pattern = Regex("[^\\s@,;<>\"'()\\[\\]{}]+@[^\\s@,;<>\"'()\\[\\]{}]+\\.[^\\s@,;<>\"'()\\[\\]{}]+")
        val emails = rows.flatMap { row ->
            row.flatMap { cell ->
                pattern.findAll(cell).map { it.value.lowercase(Locale.ROOT).trimEnd('.') }.toList()
            }.filter { it.substringAfter('@').contains('.') }.distinct()
        }
        return if (keepDuplicates) emails else emails.distinct()
    }
    val header = rows.first().indexOfFirst { it.trim().matches(Regex("(?:x|twitter|(?:(?:x|twitter)[\\s_-]*)?(?:handles?|usernames?))", RegexOption.IGNORE_CASE)) }
    val token = Regex("(?:https?://)?(?:www\\.)?(?:x|twitter)\\.com/@?[a-z0-9_]{1,15}(?!\\w)|(?<![\\w.])@[a-z0-9_]{1,15}(?!\\w)", RegexOption.IGNORE_CASE)
    val handles = rows.drop(if (header >= 0) 1 else 0).flatMap { row ->
        val candidates = if (header >= 0) listOfNotNull(row.getOrNull(header)) else row.mapNotNull { token.find(it)?.value }
        candidates.mapNotNull { raw ->
            val name = raw.trim().lowercase(Locale.ROOT)
                .replaceFirst(Regex("^(?:https?://)?(?:www\\.)?(?:x|twitter)\\.com/"), "")
                .takeWhile { it !in "/?#" }.trimStart('@')
            if (name.matches(Regex("[a-z0-9_]{1,15}"))) "@$name" else null
        }.distinct()
    }
    return if (keepDuplicates) handles else handles.distinct()
}

private fun InputStream.readLimited(limit: Int): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val size = read(buffer)
        if (size < 0) break
        require(output.size() + size <= limit) { "The selected spreadsheet is too large." }
        output.write(buffer, 0, size)
    }
    return output.toByteArray()
}

private fun excelSheets(input: InputStream, firstOnly: Boolean): List<List<List<String>>> {
    val entries = mutableMapOf<String, ByteArray>()
    var unpacked = 0
    ZipInputStream(input).use { archive ->
        while (true) {
            val entry = archive.nextEntry ?: break
            if (entry.name in setOf("xl/sharedStrings.xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels")
                || entry.name.matches(Regex("xl/worksheets/[^/]+\\.xml"))) {
                val bytes = archive.readLimited(MAX_IMPORT_BYTES - unpacked)
                unpacked += bytes.size
                entries[entry.name] = bytes
            } else {
                val bytes = archive.readLimited(MAX_IMPORT_BYTES - unpacked)
                unpacked += bytes.size
            }
        }
    }
    val shared = mutableListOf<String>()
    entries["xl/sharedStrings.xml"]?.let { bytes ->
        val value = StringBuilder()
        xml(bytes) { parser, event ->
            when {
                event == XmlPullParser.START_TAG && parser.name == "si" -> value.clear()
                event == XmlPullParser.START_TAG && parser.name == "t" -> value.append(parser.nextText())
                event == XmlPullParser.END_TAG && parser.name == "si" -> shared += value.toString()
            }
        }
    }
    val names = mutableListOf<Pair<String, String>>()
    entries["xl/workbook.xml"]?.let { bytes ->
        xml(bytes) { parser, event ->
            if (event == XmlPullParser.START_TAG && parser.name == "sheet") {
                val id = (0 until parser.attributeCount).firstOrNull { parser.getAttributeName(it) == "id" }
                if (id != null) names.add(parser.getAttributeValue(null, "name").orEmpty() to parser.getAttributeValue(id))
            }
        }
    }
    val links = mutableMapOf<String, String>()
    entries["xl/_rels/workbook.xml.rels"]?.let { bytes ->
        xml(bytes) { parser, event ->
            if (event == XmlPullParser.START_TAG && parser.name == "Relationship") {
                val id = parser.getAttributeValue(null, "Id").orEmpty()
                val target = parser.getAttributeValue(null, "Target").orEmpty()
                links[id] = if (target.startsWith('/')) target.removePrefix("/") else "xl/$target"
            }
        }
    }
    val worksheets = names.mapNotNull { (name, id) -> links[id]?.takeIf(entries::containsKey)?.let { name to it } }
        .ifEmpty { entries.keys.filter { it.startsWith("xl/worksheets/") }.sorted().map { it to it } }
    val selected = if (firstOnly) selectCodeWorksheets(worksheets) else worksheets
    return selected.map { (_, path) -> excelRows(entries.getValue(path), shared) }
}

internal fun selectCodeWorksheets(worksheets: List<Pair<String, String>>): List<Pair<String, String>> =
    listOfNotNull(worksheets.firstOrNull { Regex("\\bcodes?$", RegexOption.IGNORE_CASE).containsMatchIn(it.first.trim()) }
        ?: worksheets.firstOrNull())

private fun excelRows(bytes: ByteArray, shared: List<String>): List<List<String>> {
    val rows = mutableListOf<List<String>>()
    var row = mutableListOf<String>()
    var column = 0
    var type = ""
    val value = StringBuilder()
    xml(bytes) { parser, event ->
        when {
            event == XmlPullParser.START_TAG && parser.name == "row" -> row = mutableListOf()
            event == XmlPullParser.START_TAG && parser.name == "c" -> {
                type = parser.getAttributeValue(null, "t").orEmpty()
                column = parser.getAttributeValue(null, "r").orEmpty().takeWhile { it in 'A'..'Z' }.take(3)
                    .fold(0) { index, char -> index * 26 + (char - 'A') + 1 } - 1
                if (column < 0) column = row.size
                require(column < 16384) { "The sheet has too many columns." }
                value.clear()
            }
            event == XmlPullParser.START_TAG && parser.name in setOf("t", "v") -> value.append(parser.nextText())
            event == XmlPullParser.END_TAG && parser.name == "c" -> {
                while (row.size <= column) row.add("")
                row[column] = if (type == "s") shared.getOrNull(value.toString().toIntOrNull() ?: -1).orEmpty() else value.toString()
            }
            event == XmlPullParser.END_TAG && parser.name == "row" -> if (row.any(String::isNotBlank)) rows.add(row)
        }
    }
    return rows
}

private fun xml(bytes: ByteArray, callback: (XmlPullParser, Int) -> Unit) {
    val parser = Xml.newPullParser()
    parser.setInput(bytes.inputStream(), null)
    while (parser.eventType != XmlPullParser.END_DOCUMENT) {
        callback(parser, parser.eventType)
        parser.next()
    }
}
