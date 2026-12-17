package ai.trydevin.app

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import org.commonmark.ext.autolink.AutolinkExtension
import org.commonmark.node.BlockQuote
import org.commonmark.node.BulletList
import org.commonmark.node.Code
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.HardLineBreak
import org.commonmark.node.HtmlBlock
import org.commonmark.node.HtmlInline
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.ListItem
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.Paragraph
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.StrongEmphasis
import org.commonmark.parser.Parser
import java.net.URI

private val parser = Parser.builder().extensions(listOf(AutolinkExtension.create())).build()

internal fun safeLink(value: String): String? = runCatching {
    val url = URI(WEB_URL).resolve(value)
    when (url.scheme?.lowercase()) {
        "http", "https" -> url.takeIf { !it.host.isNullOrBlank() && it.userInfo == null }?.toString()
        "mailto" -> url.toString()
        else -> null
    }
}.getOrNull()

@Composable
internal fun Markdown(value: String) {
    if (value.isBlank()) return
    val color = MaterialTheme.colorScheme.primary
    val rendered = remember(value, color) {
        buildAnnotatedString {
            appendNode(parser.parse(value), TextLinkStyles(SpanStyle(color = color, textDecoration = TextDecoration.Underline)))
        }.let { it.subSequence(0, it.text.trimEnd().length) }
    }
    SelectionContainer { Text(rendered, style = MaterialTheme.typography.bodyMedium) }
}

private fun AnnotatedString.Builder.appendNode(node: Node, links: TextLinkStyles, depth: Int = 0) {
    fun children(nesting: Int = depth) {
        var child = node.firstChild
        while (child != null) {
            appendNode(child, links, nesting)
            child = child.next
        }
    }
    when (node) {
        is org.commonmark.node.Text -> append(node.literal)
        is SoftLineBreak, is HardLineBreak -> append('\n')
        is HtmlBlock, is HtmlInline -> Unit
        is Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(node.literal) }
        is FencedCodeBlock -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(node.literal); append('\n') }
        is IndentedCodeBlock -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(node.literal); append('\n') }
        is StrongEmphasis -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { children() }
        is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { children() }
        is Link -> {
            val target = safeLink(node.destination)
            if (target == null) children() else withLink(LinkAnnotation.Url(target, links)) { children() }
        }
        is BlockQuote -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { children() }
        is BulletList, is OrderedList -> { children(depth + 1); if (depth == 0) append('\n') }
        is ListItem -> {
            val list = node.parent
            append("  ".repeat((depth - 1).coerceAtLeast(0)))
            if (list is OrderedList) {
                var index = list.markerStartNumber ?: 1
                var previous = node.previous
                while (previous != null) { index++; previous = previous.previous }
                append("$index. ")
            } else append("• ")
            children()
        }
        is Paragraph, is org.commonmark.node.Heading -> {
            children()
            append(if (depth == 0) "\n\n" else "\n")
        }
        else -> children()
    }
}

private const val WINDSURF =
    "If you had a previous Windsurf account and your code does not work (you may see \"Exafunction\" in the top left corner of the billing page), try using a new email address."
private const val LEGACY_WINDSURF =
    "If you had a previous Windsurf account and your code does not work, try using a new email address."
private const val CANCEL_SUBSCRIPTION =
    "Cancel your current subscription, once the expiration date arrives sign up again with this code."
private const val TOP_LEFT = "Click on the account name in top left corner"
private const val ADMIN_SETTINGS = "Click on the account name in the admin settings"
private const val ON_DEMAND =
    "Using the code for on-demand credits? Redeem it at checkout on your current account. You don't need any of the steps below."

private fun threeOptions(cancel: String, step: String, label: String? = null) = listOf(
    if (label == null) "If you already have a Devin subscription, you can redeem your coupon in one of these three ways:"
    else "If you already have a Devin subscription and want to use this code for a free Devin $label plan, redeem it in one of these three ways:",
    "1. $cancel",
    "2. Create a new account in your current org",
    "   - $step",
    "   - Click Switch account",
    "   - Click \"Create new account\"",
    "3. Sign up with a completely new email address",
).joinToString("\n")

private fun twoOptions(option: String, step: String) = listOf(
    "If you already have a Devin subscription, you can redeem your coupon in one of two ways:",
    "1. $option",
    "   - $step",
    "   - Click Switch account",
    "   - Click \"Create new account\"",
    "2. Sign up with a completely new email address",
).joinToString("\n")

internal fun presetInstructions(label: String) = listOf(
    "Redeem at checkout for a free Devin $label plan or on-demand credits at https://app.devin.ai/.",
    ON_DEMAND, threeOptions(CANCEL_SUBSCRIPTION, ADMIN_SETTINGS, label), WINDSURF,
).joinToString("\n\n")

internal fun resolveInstructions(value: String): String {
    for (label in listOf("Pro", "Max")) {
        val plan = "Redeem at checkout for a free Devin $label plan"
        val checkout = "$plan at https://app.devin.ai/."
        val previous = threeOptions(CANCEL_SUBSCRIPTION, ADMIN_SETTINGS)
        val top = threeOptions(CANCEL_SUBSCRIPTION, TOP_LEFT)
        val legacy = listOf(
            listOf("$plan or on-demand credits at https://app.devin.ai/.", previous, WINDSURF),
            listOf(checkout, previous, WINDSURF),
            listOf(checkout, top, WINDSURF),
            listOf(checkout, top, LEGACY_WINDSURF),
            listOf(checkout, threeOptions("Cancel your account, once the expiration date arrives sign up again with this code", TOP_LEFT), LEGACY_WINDSURF),
            listOf(checkout, twoOptions("Create a new account in your current org", TOP_LEFT), LEGACY_WINDSURF),
            listOf(checkout, twoOptions("Create new account in your current org", "Click on account name in top left corner"), LEGACY_WINDSURF),
            listOf(checkout, "If you already have a Devin subscription, please cancel your subscription first before using the coupon in order to not be charged. Go to Settings -> Plans -> Manage billing -> Cancel subscription.", LEGACY_WINDSURF),
            listOf(checkout, LEGACY_WINDSURF),
            listOf("$plan. $LEGACY_WINDSURF"),
        )
        if (legacy.any { it.joinToString("\n\n") == value }) return presetInstructions(label)
    }
    return value
}

internal fun blockKey(key: String): String =
    if (key.any { it.code !in 32..126 }) " ~" + key.map { it.code.toString(16).padStart(4, '0') }.joinToString("")
    else if (key.startsWith("$") || key.startsWith("_")) " $key"
    else key
