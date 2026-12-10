package ai.languid.android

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

/** Icons from ICON_NAV / icon() in src/web.ts: 24px grid, 1.5px round strokes, currentColor. */
object Icons {
    const val down = "M7 10l5 5 5-5"
    const val home = "M4.5 10.5 12 4.5l7.5 6V19a.5.5 0 0 1-.5.5h-4.5v-5h-5v5H5a.5.5 0 0 1-.5-.5z"
    const val ask = "M12.2 9.3c-.7 0-1-.9-.4-1.3.9-.6 2.3-.1 2.4 1.1.1 1.6-1.6 2-3.1 1.6C9.4 10.2 8.6 8.3 9.4 6.6 10.3 4.9 12.5 4.3 14.4 5 16.6 5.8 17.4 8.4 16.3 10.4c-.8 1.4-2.3 1.9-3.4 2.7-.6.5-.8 1.1-.8 1.9"
    const val threads = "M9 7h10.5M9 12h10.5M9 17h7"
    const val compose = "M5 19h3.5L18 9.5a2.1 2.1 0 0 0-3-3L5.5 16zM13.5 8l2.5 2.5"
    const val send = "M12 19V5.5M6.5 11 12 5.5l5.5 5.5"
    const val stop = "M9 7h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"
    const val done = "M5.5 12.5l4.5 4.5 8.5-9.5"
    const val x = "M7 7l10 10M17 7 7 17"
    const val back = "M14.5 6 8.5 12l6 6"
    const val chat = "M5 6.5c0-1.1.9-2 2-2h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H10l-4 3.5v-3.5H7a2 2 0 0 1-2-2z"
    const val new = "M12 5.5v13M5.5 12h13"
}

/** The shell's spiral from SPIRAL in src/web.ts (its 64 grid, viewBox 8 19 31 37). Running draws it outward and loops. */
const val SPIRAL = "M24.12 32.05 L23.68 32.12 L23.24 32.26 L22.80 32.46 L22.38 32.73 L21.98 33.06 L21.60 33.45 L21.27 33.90 L20.98 34.41 L20.76 34.96 L20.59 35.56 L20.50 36.20 L20.48 36.86 L20.54 37.54 L20.69 38.23 L20.93 38.92 L21.25 39.59 L21.67 40.23 L22.16 40.84 L22.75 41.40 L23.40 41.90 L24.14 42.34 L24.93 42.69 L25.78 42.95 L26.68 43.12 L27.61 43.19 L28.56 43.14 L29.52 42.99 L30.48 42.72 L31.42 42.33 L32.33 41.83 L33.19 41.22 L34.00 40.49 L34.72 39.67 L35.37 38.75 L35.91 37.74 L36.34 36.66 L36.66 35.52 L36.84 34.32 L36.89 33.10 L36.80 31.85 L36.56 30.60 L36.18 29.37 L35.66 28.16 L34.99 27.01 L34.18 25.92 L33.24 24.92 L32.18 24.01 L31.00 23.22 L29.72 22.55 L28.36 22.03 L26.92 21.65 L25.44 21.44 L23.91 21.39 L22.37 21.52 L20.83 21.82 L19.32 22.30 L17.85 22.96 L16.44 23.78 L15.12 24.78 L13.90 25.93 L12.80 27.22 L11.85 28.65 L11.05 30.19 L10.42 31.83 L9.97 33.55 L9.72 35.34 L9.66 37.16 L9.81 39.00 L10.17 40.83 L10.74 42.63 L11.51 44.38 L12.49 46.04 L13.65 47.61 L15.00 49.04 L16.52 50.34 L18.19 51.47 L19.99 52.41 L21.91 53.16 L23.92 53.69 L26.00 54.00"

private fun parse(d: String): Path = PathParser().parsePathString(d).toPath()

@Composable
fun Glyph(d: String, color: Color, size: Dp = 20.dp, modifier: Modifier = Modifier, dot: Offset? = null) {
    val path = remember(d) { parse(d) }
    Canvas(modifier.size(size)) {
        val k = this.size.width / 24f
        scale(k, k, pivot = Offset.Zero) {
            drawPath(path, color, style = Stroke(width = 1.5f / k * density, cap = StrokeCap.Round, join = StrokeJoin.Round))
            if (dot != null) drawCircle(color, radius = 0.9f, center = dot)
        }
    }
}

/** The asking icon: a question mark grown from a curl of shell (ICON_NEEDS_YOU). Never red. */
@Composable
fun AskGlyph(color: Color, size: Dp = 20.dp) = Glyph(Icons.ask, color, size, dot = Offset(12.1f, 18.6f))

@Composable
fun ThreadsGlyph(color: Color, size: Dp = 20.dp) {
    val path = remember { parse(Icons.threads) }
    Canvas(Modifier.size(size)) {
        val k = this.size.width / 24f
        scale(k, k, pivot = Offset.Zero) {
            drawPath(path, color, style = Stroke(width = 1.5f / k * density, cap = StrokeCap.Round))
            for (y in listOf(7f, 12f, 17f)) drawCircle(color, radius = 0.9f, center = Offset(5f, y))
        }
    }
}

/** A run in progress: the spiral drawing outward, the one loop in the interface. */
@Composable
fun Running(color: Color, size: Dp = 16.dp) {
    val t by rememberInfiniteTransition(label = "run").animateFloat(
        initialValue = 0.36f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1600), RepeatMode.Reverse), label = "draw",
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
