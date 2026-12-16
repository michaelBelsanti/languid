package ai.languid.android

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Icons from ICON_NAV / icon() in src/web.ts (circles and rects written as paths): 24px grid, 1.5px round strokes. */
object Icons {
    const val down = "M7 10l5 5 5-5" // ICON_CARET
    const val home = "M8 19.5H6.5a2 2 0 0 1-2-2V11L12 4l7.5 7v6.5a2 2 0 0 1-2 2H15c-3.4 0-5.8-1.9-5.8-4.5a2.8 2.8 0 1 1 5.6 0c0 1-.5 1.5-1.1 1.8" // NAV_HOME
    const val inbox = "M3.8 10v7.3a2.2 2.2 0 0 0 2.2 2.2h12a2.2 2.2 0 0 0 2.2-2.2V10L12 15 3.8 10Zm0 0L7 7.5M20.2 10 17 7.5M7 11.8V4.5h10v7.3M10 8h4" // ICON_INBOX: the Inbox, and anything waiting on the owner (docs/design-system.md)
    const val threads = "M4.5 20c5.2 0 8.5-2.6 8.5-5.6a2.5 2.5 0 0 0-5 0c0 2.5 2.8 3.4 5.4 3.4 4.2 0 7.1-2.8 7.1-6.7C20.5 7 17 4 12 4s-8.5 3.1-8.5 7.2c0 1.7.5 3 1.5 4" // RAIL_THREADS
    const val new = "M12 5.5v13M5.5 12h13" // NAV_PLUS
    const val send = "M12 19V5.5M6.5 11 12 5.5l5.5 5.5" // ICON_SEND
    const val done = "M5.5 12.5l4 4 9-9" // NAV_CHECK
    const val x = "M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" // NAV_CLOSE
    const val back = "M14 7l-5 5 5 5" // ICON_CHEVRON, mirrored
    const val search = "M5 11a6 6 0 1 0 12 0a6 6 0 1 0 -12 0M15.5 15.5l4 4" // ICON_SEARCH
    const val mic = "M9 6.5a3 3 0 0 1 6 0v5a3 3 0 0 1 -6 0zM6 11.5a6 6 0 0 0 12 0M12 17.5v3" // ICON_MIC
    const val camera = "M4.5 8.5h3l1.5-2h6l1.5 2h3v10h-15zM8.8 13a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0" // no web icon
    const val photo = "M6.5 5h11a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1 -2.5 2.5h-11a2.5 2.5 0 0 1 -2.5 -2.5v-9a2.5 2.5 0 0 1 2.5 -2.5zM7.5 10a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M19.5 15.5 15 11l-8 8" // ICON_IMAGE
    const val computer = "M6 5.5h12a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1 -1.5 1.5h-12a1.5 1.5 0 0 1 -1.5 -1.5v-7a1.5 1.5 0 0 1 1.5 -1.5zM2.5 19h19" // ICON_COMPUTER
    const val bell = "M6.5 16v-5a5.5 5.5 0 0 1 11 0v5l1.5 2h-14zM10 20.5a2 2 0 0 0 4 0" // NAV_BELL
    const val out = "M14 4.5H6a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h8M10.5 12h9M16.5 8.5 20 12l-3.5 3.5" // NAV_OUT
    const val settings = "M8.4 5.76Q10.07 5.27 10.25 3.78Q10.35 2.64 12 2.5Q13.65 2.64 13.75 3.78Q13.93 5.27 15.6 5.76Q16.86 6.96 18.24 6.38Q19.28 5.89 20.23 7.25Q20.93 8.75 19.99 9.4Q18.79 10.31 19.2 12Q18.79 13.69 19.99 14.6Q20.93 15.25 20.23 16.75Q19.28 18.11 18.24 17.62Q16.86 17.04 15.6 18.24Q13.93 18.73 13.75 20.22Q13.65 21.36 12 21.5Q10.35 21.36 10.25 20.22Q10.07 18.73 8.4 18.24Q7.14 17.04 5.76 17.62Q4.72 18.11 3.77 16.75Q3.07 15.25 4.01 14.6Q5.21 13.69 4.8 12Q5.21 10.31 4.01 9.4Q3.07 8.75 3.77 7.25Q4.72 5.89 5.76 6.38Q7.14 6.96 8.4 5.76ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z" // NAV_GEAR
    const val account = "M15.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM5 19.5c.5-3.3 3.4-5.1 7-5.1s6.5 1.8 7 5.1" // NAV_ACCOUNT
    const val rename = "M5 19h3.5L18 9.5a2.1 2.1 0 0 0-3-3L5.5 16zM13.5 8l2.5 2.5" // ICON_RENAME
    const val memory = "M13 20H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7c0 3.6-2.7 7-6 7-3.1 0-3.1-5.8 1.1-5.8H16M9 8.2h6M9 11.5h3" // RAIL_MEMORY
    const val model = "M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6zM18 16.5c.2 1.1.8 1.7 1.9 1.9-1.1.2-1.7.8-1.9 1.9-.2-1.1-.8-1.7-1.9-1.9 1.1-.2 1.7-.8 1.9-1.9z" // ICON_MODEL
    const val shield = "M12 3.8l6.5 2.6v5.1c0 4-2.8 7-6.5 8.7-3.7-1.7-6.5-4.7-6.5-8.7V6.4zM12 9v3.5M12 15.3v.2" // ICON_SHIELD
    const val pin = "M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8" // memory page ICON_PIN
    const val book = "M5 4.5h10a2 2 0 0 1 2 2V20H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h10" // memory page ICON_BOOK
    const val lock = "M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM8 11V8a4 4 0 0 1 8 0v3" // memory page ICON_LOCK
    const val copy = "M11 8h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM15 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" // ICON_COPY
    const val forward = "M10 7l5 5-5 5" // ICON_CHEVRON
    const val theme = "M19.5 14.5A8 8 0 1 1 9.5 4.5a6.5 6.5 0 0 0 10 10z" // no web icon: a crescent, for Theme
    const val wrap = "M4.5 6.5h15M4.5 12h12.5a2.5 2.5 0 0 1 0 5H12M14 15l-2 2 2 2M4.5 17.5h4" // no web icon: Wrap on a code block
    const val thumbUp = "M7 11v9H4v-9zM7 11l4-8a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.3 6A2 2 0 0 1 17.7 20H7" // THUMB_UP
    const val thumbDown = "M7 13V4H4v9zM7 13l4 8a2 2 0 0 0 3-2l-1-5h6a2 2 0 0 0 2-2.3l-1.3-6A2 2 0 0 0 17.7 4H7" // THUMB_DOWN
    const val archive = "M5 5h14a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 13h4" // ICON_ARCHIVE
    const val key = "M4.5 15.5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0M10.5 13l8.5-8.5M15.5 8l2.5 2.5M17.5 6l2 2" // no web icon: Models and keys
    const val external = "M13.5 5.5h5v5M18.5 5.5 11 13M16.5 13.5V18a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V8a.5.5 0 0 1 .5-.5h4.5" // ICON_EXTERNAL
}

/** ICON_STOP: a filled square. */
@Composable
fun StopGlyph(color: Color, size: Dp = 20.dp) = Canvas(Modifier.size(size)) {
    val k = this.size.width / 24f
    drawRoundRect(color, topLeft = Offset(7f * k, 7f * k), size = androidx.compose.ui.geometry.Size(10f * k, 10f * k), cornerRadius = androidx.compose.ui.geometry.CornerRadius(1.5f * k))
}

/** The snail's foot and feeler (MARK in src/web.ts), drawn with SPIRAL as the whole mark. */
private const val FOOT = "M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"
private const val ANT = "M53 45 C53 39 56 35 57 31"

/** The shell's spiral from SPIRAL in src/web.ts (its 64 grid, viewBox 8 19 31 37). Running draws it outward and loops. */
const val SPIRAL = "M24.12 32.05 L23.68 32.12 L23.24 32.26 L22.80 32.46 L22.38 32.73 L21.98 33.06 L21.60 33.45 L21.27 33.90 L20.98 34.41 L20.76 34.96 L20.59 35.56 L20.50 36.20 L20.48 36.86 L20.54 37.54 L20.69 38.23 L20.93 38.92 L21.25 39.59 L21.67 40.23 L22.16 40.84 L22.75 41.40 L23.40 41.90 L24.14 42.34 L24.93 42.69 L25.78 42.95 L26.68 43.12 L27.61 43.19 L28.56 43.14 L29.52 42.99 L30.48 42.72 L31.42 42.33 L32.33 41.83 L33.19 41.22 L34.00 40.49 L34.72 39.67 L35.37 38.75 L35.91 37.74 L36.34 36.66 L36.66 35.52 L36.84 34.32 L36.89 33.10 L36.80 31.85 L36.56 30.60 L36.18 29.37 L35.66 28.16 L34.99 27.01 L34.18 25.92 L33.24 24.92 L32.18 24.01 L31.00 23.22 L29.72 22.55 L28.36 22.03 L26.92 21.65 L25.44 21.44 L23.91 21.39 L22.37 21.52 L20.83 21.82 L19.32 22.30 L17.85 22.96 L16.44 23.78 L15.12 24.78 L13.90 25.93 L12.80 27.22 L11.85 28.65 L11.05 30.19 L10.42 31.83 L9.97 33.55 L9.72 35.34 L9.66 37.16 L9.81 39.00 L10.17 40.83 L10.74 42.63 L11.51 44.38 L12.49 46.04 L13.65 47.61 L15.00 49.04 L16.52 50.34 L18.19 51.47 L19.99 52.41 L21.91 53.16 L23.92 53.69 L26.00 54.00"

private fun parse(d: String): Path = PathParser().parsePathString(d).toPath()

@Composable
fun Glyph(d: String, color: Color, size: Dp = 20.dp, modifier: Modifier = Modifier) {
    val path = remember(d) { parse(d) }
    Canvas(modifier.size(size)) {
        val k = this.size.width / 24f
        scale(k, k, pivot = Offset.Zero) {
            drawPath(path, color, style = Stroke(width = 1.5f / k * density, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

/** Three dots: the overflow menu. */
@Composable
fun MoreGlyph(color: Color, size: Dp = 20.dp) = Canvas(Modifier.size(size)) {
    val k = this.size.width / 24f
    for (x in listOf(6f, 12f, 18f)) drawCircle(color, radius = 1.2f * k, center = Offset(x * k, 12f * k))
}

/** The whole mark: the shell's spiral, its foot and feeler, for sign-in only. */
@Composable
fun Mark(color: Color, height: Dp) {
    val paths = remember { listOf(parse(SPIRAL), parse(FOOT), parse(ANT)) }
    Canvas(Modifier.size(width = height * (53.5f / 38.5f), height = height)) {
        val k = this.size.height / 38.5f
        translate(-6.5f * k, -18.5f * k) {
            scale(k, k, pivot = Offset.Zero) {
                for (p in paths) drawPath(p, color, style = Stroke(width = 5.5f, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
    }
}

/** A thread's state in a list: a still spiral while it runs, the Inbox icon while it waits for approval (never a question mark), X when it failed. Nothing when done or idle. */
@Composable
fun StateGlyph(state: String?, size: Dp = 16.dp) {
    val c = T.c
    when (state) {
        "running" -> Spiral(c.fg, size, 1f)
        "waiting" -> Glyph(Icons.inbox, c.fg, size + 2.dp)
        "failed" -> Glyph(Icons.x, c.muted, size)
        else -> {}
    }
}

/** A run in progress: the whole spiral drawn from nothing to complete, then again. Only on a thread's "Working" line. */
@Composable
fun Running(color: Color, size: Dp = 16.dp) {
    val t by rememberInfiniteTransition(label = "run").animateFloat(
        initialValue = 0f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1800, easing = LinearEasing), RepeatMode.Restart), label = "draw",
    )
    Spiral(color, size, t)
}

/** The spiral drawn to `t` of its length (0 to 1). */
@Composable
fun Spiral(color: Color, size: Dp, t: Float) {
    val path = remember { parse(SPIRAL) }
    val length = remember(path) { PathMeasure().apply { setPath(path, false) }.length }
    Canvas(Modifier.size(size)) {
        val k = this.size.height / 37f
        translate(-8f * k + (this.size.width - 31f * k) / 2f, -19f * k) {
            scale(k, k, pivot = Offset.Zero) {
                val part = Path()
                PathMeasure().apply { setPath(path, false) }.getSegment(0f, length * t, part, true)
                drawPath(part, color, style = Stroke(width = 1.5f / k * density, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
    }
}
