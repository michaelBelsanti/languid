package ai.languid.android

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** A reply's Markdown, laid out block by block. */
sealed interface Md {
    data class Para(val text: String) : Md
    data class Heading(val level: Int, val text: String) : Md
    data class Code(val text: String) : Md
    data class Quote(val blocks: List<Md>) : Md
    /** One list item: `marker` is the source's number ("3.") or null for a bullet; `depth` its nesting. */
    data class Item(val marker: String?, val depth: Int, val text: String) : Md
    data object Rule : Md
}

private val HEADING = Regex("^ {0,3}(#{1,6})\\s+(.*?)\\s*#*\\s*$")
private val RULE = Regex("^ {0,3}([-*_])( *\\1){2,} *$")
private val ITEM = Regex("^(\\s*)([-*+]|\\d{1,9}[.)])\\s+(.*)$")
private val QUOTE = Regex("^ {0,3}> ?(.*)$")
private val FENCE = Regex("^ {0,3}(`{3,}|~{3,})")

private fun indent(s: String) = s.fold(0) { n, ch -> n + if (ch == '\t') 4 else 1 }

/** Blocks from Markdown source. An unclosed fence (a reply still being written) runs to the end. */
fun parseMarkdown(src: String): List<Md> {
    val lines = src.replace("\r\n", "\n").split('\n')
    val out = mutableListOf<Md>()
    val para = mutableListOf<String>()
    fun flush() {
        if (para.isNotEmpty()) out.add(Md.Para(para.joinToString("\n").trim()))
        para.clear()
    }
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val fence = FENCE.find(line)
        when {
            fence != null -> {
                flush()
                val mark = fence.groupValues[1]
                val body = mutableListOf<String>()
                i++
                while (i < lines.size && !lines[i].trimStart().startsWith(mark)) body.add(lines[i++])
                out.add(Md.Code(body.joinToString("\n").trimEnd()))
            }
            line.isBlank() -> flush()
            HEADING.matches(line) -> {
                flush()
                val m = HEADING.find(line)!!
                out.add(Md.Heading(m.groupValues[1].length, m.groupValues[2]))
            }
            RULE.matches(line) -> { flush(); out.add(Md.Rule) }
            QUOTE.matches(line) -> {
                flush()
                val body = mutableListOf<String>()
                while (i < lines.size && QUOTE.matches(lines[i])) body.add(QUOTE.find(lines[i++])!!.groupValues[1])
                out.add(Md.Quote(parseMarkdown(body.joinToString("\n"))))
                continue
            }
            ITEM.matches(line) -> {
                flush()
                val m = ITEM.find(line)!!
                val lead = indent(m.groupValues[1])
                val marker = m.groupValues[2].takeIf { it[0].isDigit() }
                val text = StringBuilder(m.groupValues[3])
                // Indented lines that follow belong to the item.
                while (i + 1 < lines.size) {
                    val next = lines[i + 1]
                    if (next.isBlank() || ITEM.matches(next) || FENCE.containsMatchIn(next) || indent(next.takeWhile { it == ' ' || it == '\t' }) <= lead) break
                    text.append('\n').append(next.trim())
                    i++
                }
                out.add(Md.Item(marker, lead / 2, text.toString()))
            }
            else -> para.add(line)
        }
        i++
    }
    flush()
    return out
}

private const val ESCAPABLE = "\\`*_{}[]()#+-.!~>|"

private fun Char.word() = isLetterOrDigit()

/** Inline Markdown: code, bold, italic, strikethrough, links and bare URLs. */
fun inlineMarkdown(s: String, c: Tokens): AnnotatedString = buildAnnotatedString { inline(s, c) }

private fun AnnotatedString.Builder.inline(s: String, c: Tokens) {
    val plain = StringBuilder()
    fun flush() {
        if (plain.isNotEmpty()) append(plain.toString())
        plain.clear()
    }
    /** The span between a delimiter at i and its closing pair, or null when it doesn't close. */
    fun closing(d: String, from: Int): Int? {
        val start = from + d.length
        if (start >= s.length || s[start].isWhitespace()) return null
        var j = start
        while (true) {
            j = s.indexOf(d, j)
            if (j < 0) return null
            val single = d.length == 1
            when {
                j == start -> j++
                s[j - 1].isWhitespace() -> j++
                // A single * mustn't close on half of a **.
                single && j + 1 < s.length && s[j + 1] == d[0] -> j += 2
                d[0] == '_' && j + d.length < s.length && s[j + d.length].word() -> j++
                else -> return j
            }
        }
    }
    var i = 0
    while (i < s.length) {
        val ch = s[i]
        if (ch == '\\' && i + 1 < s.length && s[i + 1] in ESCAPABLE) {
            plain.append(s[i + 1]); i += 2; continue
        }
        if (ch == '`') {
            var n = 0
            while (i + n < s.length && s[i + n] == '`') n++
            val ticks = "`".repeat(n)
            val end = s.indexOf(ticks, i + n)
            if (end > 0) {
                flush()
                withStyle(SpanStyle(fontFamily = Mono, fontSize = 0.9.em, background = c.code)) { append(s.substring(i + n, end)) }
                i = end + n
            } else {
                plain.append(ticks); i += n
            }
            continue
        }
        val pair = when {
            s.startsWith("**", i) || s.startsWith("__", i) -> s.substring(i, i + 2)
            s.startsWith("~~", i) -> "~~"
            ch == '*' -> "*"
            ch == '_' && (i == 0 || !s[i - 1].word()) -> "_"
            else -> null
        }
        if (pair != null) {
            val end = closing(pair, i)
            if (end != null) {
                flush()
                val style = when (pair) {
                    "**", "__" -> SpanStyle(fontWeight = c.strong, color = c.fg)
                    "~~" -> SpanStyle(textDecoration = TextDecoration.LineThrough)
                    else -> SpanStyle(fontStyle = FontStyle.Italic)
                }
                withStyle(style) { inline(s.substring(i + pair.length, end), c) }
                i = end + pair.length
            } else {
                plain.append(pair); i += pair.length
            }
            continue
        }
        if (ch == '[') {
            val close = s.indexOf(']', i + 1)
            val paren = if (close > 0 && close + 1 < s.length && s[close + 1] == '(') s.indexOf(')', close + 2) else -1
            val url = if (paren > 0) s.substring(close + 2, paren).trim().substringBefore(' ').removeSurrounding("<", ">") else ""
            if (paren > 0 && url.safeLink()) {
                flush()
                withLink(link(url, c)) { inline(s.substring(i + 1, close), c) }
                i = paren + 1
                continue
            }
        }
        if ((ch == 'h' && (s.startsWith("https://", i) || s.startsWith("http://", i))) && (i == 0 || !s[i - 1].word())) {
            var end = i
            while (end < s.length && !s[end].isWhitespace() && s[end] != '<' && s[end] != '>') end++
            // Trailing punctuation belongs to the sentence; a closing paren only when it has no opener in the URL.
            while (end > i) {
                val last = s[end - 1]
                val opens = s.substring(i, end).count { it == '(' }
                val closes = s.substring(i, end).count { it == ')' }
                if (last in ".,;:!?'\"*_" || (last == ')' && closes > opens)) end-- else break
            }
            val url = s.substring(i, end)
            flush()
            withLink(link(url, c)) { append(url) }
            i = end
            continue
        }
        plain.append(ch)
        i++
    }
    flush()
}

private fun String.safeLink() = startsWith("https://") || startsWith("http://") || startsWith("mailto:")

private fun link(url: String, c: Tokens) =
    LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = c.fg, textDecoration = TextDecoration.Underline)))

private val Block = RoundedCornerShape(12.dp)

/**
 * Fenced code: the one filled surface, scrolling sideways unless wrapped, with Copy (the copy icon and the word, then
 * the check and Copied) and Wrap under it, as the web's code blocks have them.
 */
@Composable
fun CodeBlock(text: String) {
    val c = T.c
    var wrap by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Box(Modifier.fillMaxWidth().clip(Block).background(c.code).let { if (wrap) it else it.horizontalScroll(rememberScrollState()) }.padding(horizontal = 12.dp, vertical = 9.dp)) {
            BasicText(text, style = T.code.copy(color = c.fg), softWrap = wrap)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            CopyButton(text)
            Row(
                Modifier.height(28.dp).clip(RoundedCornerShape(999.dp)).clickable { wrap = !wrap }.padding(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Glyph(Icons.wrap, if (wrap) c.fg else c.muted, 15.dp)
                BasicText("Wrap", style = T.xs.copy(color = if (wrap) c.fg else c.muted))
            }
        }
    }
}

/** A reply in Markdown, selectable; links open in the browser. Fenced code is the one filled surface. */
@Composable
fun Markdown(text: String) {
    val blocks = remember(text) { parseMarkdown(text) }
    SelectionContainer { Blocks(blocks, T.c.ink2) }
}

@Composable
private fun Blocks(blocks: List<Md>, color: Color) {
    val c = T.c
    val body = T.md.copy(color = color, fontSize = 15.sp)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        var i = 0
        while (i < blocks.size) {
            when (val b = blocks[i]) {
                is Md.Para -> BasicText(remember(b, c) { inlineMarkdown(b.text, c) }, style = body)
                is Md.Heading -> BasicText(
                    remember(b, c) { inlineMarkdown(b.text, c) },
                    style = body.copy(
                        color = c.fg, fontWeight = c.strong,
                        fontSize = when (b.level) { 1 -> 19.sp; 2 -> 17.sp; else -> 15.sp },
                        lineHeight = when (b.level) { 1 -> 26.sp; 2 -> 24.sp; else -> 22.sp },
                    ),
                    modifier = Modifier.padding(top = 4.dp),
                )
                is Md.Code -> CodeBlock(b.text)
                is Md.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
                    Box(Modifier.width(2.dp).fillMaxHeight().background(c.line))
                    Box(Modifier.padding(start = 12.dp)) { Blocks(b.blocks, c.muted) }
                }
                Md.Rule -> Box(Modifier.fillMaxWidth().padding(vertical = 4.dp).height(1.dp).background(c.hair))
                is Md.Item -> {
                    // A run of items is one list, set closer than paragraphs.
                    val start = i
                    while (i + 1 < blocks.size && blocks[i + 1] is Md.Item) i++
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (item in blocks.subList(start, i + 1)) {
                            item as Md.Item
                            Row(Modifier.padding(start = (item.depth * 18).dp)) {
                                BasicText(item.marker ?: "•", Modifier.widthIn(min = 18.dp).padding(end = 6.dp), body.copy(color = c.muted))
                                BasicText(remember(item, c) { inlineMarkdown(item.text, c) }, style = body)
                            }
                        }
                    }
                }
            }
            i++
        }
    }
}
