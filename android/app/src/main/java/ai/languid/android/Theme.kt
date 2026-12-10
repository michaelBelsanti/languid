package ai.languid.android

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** Foot and shell tokens (TOKENS_LIGHT / TOKENS_DARK in src/web.ts; the code wins). */
@Immutable
data class Tokens(
    val bg: Color,
    val fg: Color,
    val ink2: Color,
    val muted: Color,
    val faint: Color,
    val line: Color,
    val hair: Color,
    val code: Color,
    val tint: Color,
    val tint2: Color,
    val red: Color,
    val strong: FontWeight,
    val dark: Boolean,
)

val Light = Tokens(
    bg = Color(0xFFFAF9F6), fg = Color(0xFF1C1A17), ink2 = Color(0xFF2F2C28), muted = Color(0xFF59544D),
    faint = Color(0xFF7A746B), line = Color(0xFFD6D0C5), hair = Color(0xFFE9E5DE), code = Color(0xFFF1EEE8),
    tint = Color(0x0A1C1A17), tint2 = Color(0x121C1A17), red = Color(0xFF8F2D1F), strong = FontWeight.SemiBold, dark = false,
)

val Dark = Tokens(
    bg = Color(0xFF131210), fg = Color(0xFFECE8E1), ink2 = Color(0xFFECE8E1), muted = Color(0xFFABA59B),
    faint = Color(0xFF706B64), line = Color(0xFF3A3631), hair = Color(0xFF2A2724), code = Color(0xFF1D1B18),
    tint = Color(0x0DECE8E1), tint2 = Color(0x17ECE8E1), red = Color(0xFFD98B7A), strong = FontWeight.Medium, dark = true,
)

val Display = FontFamily(Font(R.font.comfortaa, FontWeight.Normal))
val Sans = FontFamily(Font(R.font.libre_franklin, FontWeight.Normal), Font(R.font.libre_franklin_medium, FontWeight.Medium))
val Mono = FontFamily.Monospace

val LocalTokens = staticCompositionLocalOf { Light }

object T {
    val c: Tokens @Composable get() = LocalTokens.current
    // --t-xs 12, --t-sm 14, --t-md 16, --d-sm 20, --d-md 24, --d-xl ~32 on a phone.
    val xs = TextStyle(fontFamily = Sans, fontSize = 12.sp, lineHeight = 16.sp)
    val sm = TextStyle(fontFamily = Sans, fontSize = 14.sp, lineHeight = 20.sp)
    val md = TextStyle(fontFamily = Sans, fontSize = 16.sp, lineHeight = 24.sp)
    val label = TextStyle(fontFamily = Sans, fontSize = 12.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.96.sp)
    val name = TextStyle(fontFamily = Display, fontSize = 20.sp, lineHeight = 24.sp)
    val title = TextStyle(fontFamily = Display, fontSize = 32.sp, lineHeight = 36.sp)
    val big = TextStyle(fontFamily = Display, fontSize = 24.sp, lineHeight = 28.sp)
    val code = TextStyle(fontFamily = Mono, fontSize = 13.sp, lineHeight = 19.sp)
}

@Composable
fun LanguidTheme(mode: String = "system", content: @Composable () -> Unit) {
    val dark = when (mode) { "light" -> false; "dark" -> true; else -> isSystemInDarkTheme() }
    val t = if (dark) Dark else Light
    // Compose's default selection handles and highlight are blue; use ink instead.
    val selection = TextSelectionColors(handleColor = t.fg, backgroundColor = t.fg.copy(alpha = if (t.dark) 0.25f else 0.2f))
    CompositionLocalProvider(LocalTokens provides t, LocalTextSelectionColors provides selection, content = content)
}
