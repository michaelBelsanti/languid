package ai.languid.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.viewmodel.compose.viewModel
import java.time.Duration
import java.time.Instant

// Radii, one system: pills for controls, the dock and the composer; 12 for code; 18 for menus and tiles; 24 for a sheet's top.
private val Pill = RoundedCornerShape(999.dp)
private val Panel = RoundedCornerShape(18.dp)
private val Block = RoundedCornerShape(12.dp)
private val Sheet = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
/** The composer: a pill at one line (48dp tall), keeping the same 24dp corners as it grows. */
private val Field = RoundedCornerShape(24.dp)

/** All motion: 120ms, ease-out. */
private fun <T> quick() = tween<T>(120, easing = FastOutSlowInEasing)

@Composable
fun App(m: AppModel = viewModel()) {
    val c = T.c
    val ctx = LocalContext.current
    // Notifications: asked once, after sign-in, never at launch.
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    LaunchedEffect(m.session != null) {
        if (m.session != null && Notifier.shouldAsk(ctx)) {
            Notifier.markAsked(ctx)
            ask.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    // Push through the phone's UnifiedPush distributor, when it has one and the service pushes.
    val vapid = m.session?.vapidPublicKey
    LaunchedEffect(vapid) { (ctx as? android.app.Activity)?.let { Push.enable(it, vapid) } }
    Box(Modifier.fillMaxSize().background(c.bg)) {
        Box(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
            if (!m.signedIn) SignIn(m) else Main(m)
        }
        // Menus and sheets dim the whole screen, under the status bar too.
        if (m.signedIn) {
            if (m.threadMenu && m.screen == Screen.Chat) ThreadMenu(m) { m.threadMenu = false }
            AttachSheet(m)
        }
        m.error?.let { Box(Modifier.systemBarsPadding()) { ErrorLine(it) { m.error = null } } }
        m.notice?.let { Box(Modifier.systemBarsPadding()) { Toast(it, m.undo) { m.dismissNotice() } } }
    }
}

// ---------- Controls ----------

@Composable
fun Text(text: String, style: TextStyle, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE) =
    androidx.compose.foundation.text.BasicText(text, modifier, style, maxLines = maxLines, overflow = TextOverflow.Ellipsis)

@Composable
fun Text(text: AnnotatedString, style: TextStyle, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE) =
    androidx.compose.foundation.text.BasicText(text, modifier, style, maxLines = maxLines, overflow = TextOverflow.Ellipsis)

/** A pill button: filled (one per place), outlined, or quiet text. */
@Composable
fun Btn(text: String, primary: Boolean = false, quiet: Boolean = false, height: Dp = 32.dp, onClick: () -> Unit) {
    val c = T.c
    val mod = Modifier.height(height).clip(Pill).let {
        when {
            primary -> it.background(c.fg)
            quiet -> it
            else -> it.border(1.dp, c.line, Pill)
        }
    }.clickable(onClick = onClick).padding(horizontal = if (quiet) 8.dp else if (height > 40.dp) 28.dp else 14.dp)
    Box(mod, contentAlignment = Alignment.Center) {
        Text(text, T.sm.copy(color = if (primary) c.bg else c.fg, fontWeight = FontWeight.Medium))
    }
}

/** A round icon button: outlined, filled ink, or bare. */
@Composable
fun Round(size: Dp = 36.dp, filled: Boolean = false, outlined: Boolean = true, onClick: () -> Unit, content: @Composable (Color) -> Unit) {
    val c = T.c
    Box(
        Modifier.size(size).clip(CircleShape)
            .then(if (filled) Modifier.background(c.fg) else if (outlined) Modifier.border(1.dp, c.line, CircleShape) else Modifier)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { content(if (filled) c.bg else c.fg) }
}

@Composable
fun Label(text: String, modifier: Modifier = Modifier) = Text(text.uppercase(), T.label.copy(color = T.c.muted), modifier)

@Composable
fun Hairline(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(T.c.hair))

@Composable
fun ErrorLine(text: String, onDismiss: () -> Unit) {
    val c = T.c
    Box(Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.TopCenter) {
        Row(
            Modifier.clip(Panel).background(c.bg).border(1.dp, c.line, Panel).clickable(onClick = onDismiss).padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(text, T.sm.copy(color = c.red), Modifier.weight(1f, fill = false), maxLines = 3)
            Glyph(Icons.x, c.muted, 16.dp)
        }
    }
}

/**
 * What an action just did, in the service's words: the check in front, at the bottom, gone after 6 seconds or a tap.
 * One with Undo stays until it's used or closed (docs/design-system.md, toast).
 */
@Composable
fun Toast(text: String, undo: (() -> Unit)? = null, onDismiss: () -> Unit) {
    val c = T.c
    if (undo == null) LaunchedEffect(text) { kotlinx.coroutines.delay(6000); onDismiss() }
    Box(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 84.dp), contentAlignment = Alignment.BottomCenter) {
        Row(
            Modifier.clip(Panel).background(c.bg).border(1.dp, c.line, Panel).clickable(onClick = onDismiss).padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Glyph(Icons.done, c.fg, 16.dp)
            Text(text, T.sm.copy(color = c.fg), Modifier.weight(1f, fill = false), maxLines = 3)
            if (undo != null) Btn("Undo", quiet = true, onClick = undo)
        }
    }
}

private val scrim: Color @Composable get() = if (T.c.dark) Color(0x80000000) else Color(0x38000000)

private fun open(ctx: android.content.Context, url: String) = ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))

/** Swallows taps so they don't reach a scrim underneath. */
@Composable
private fun Modifier.solid(): Modifier = clickable(remember { MutableInteractionSource() }, null) {}

// ---------- Sign in ----------

@Composable
fun SignIn(m: AppModel) {
    val c = T.c
    val ctx = LocalContext.current
    val s = m.signIn
    var own by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxSize().padding(28.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Mark(c.fg, 64.dp)
        Spacer(Modifier.height(20.dp))
        Text("Languid", T.title.copy(color = c.fg, fontSize = 34.sp, lineHeight = 40.sp))
        Spacer(Modifier.height(36.dp))
        if (s == null) {
            val address = own
            if (address != null) {
                Box(Modifier.widthIn(max = 320.dp).fillMaxWidth().height(44.dp).clip(Pill).border(1.dp, c.line, Pill).padding(horizontal = 18.dp), contentAlignment = Alignment.CenterStart) {
                    if (address.isEmpty()) Text("Your Languid's address", T.md.copy(color = c.muted, fontSize = 15.sp))
                    BasicTextField(
                        address, { own = it }, singleLine = true,
                        textStyle = T.md.copy(color = c.fg, fontSize = 15.sp), cursorBrush = SolidColor(c.fg),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { m.beginSignIn(address) }),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(12.dp))
            }
            Btn("Sign in", primary = true, height = 44.dp) { m.beginSignIn(own ?: DEFAULT_SERVICE) }
            Spacer(Modifier.height(14.dp))
            Btn(if (own == null) "Self-hosting?" else "Use languid.ai", quiet = true) { own = if (own == null) "" else null }
        } else {
            Text("Your code", T.sm.copy(color = c.muted))
            Spacer(Modifier.height(10.dp))
            Text(s.code, T.title.copy(color = c.fg, fontFamily = Mono, fontSize = 34.sp, letterSpacing = 4.sp))
            Spacer(Modifier.height(24.dp))
            Btn("Open the browser again") { open(ctx, s.url) }
            Spacer(Modifier.height(16.dp))
            Text("Waiting for sign-in", T.sm.copy(color = c.muted))
            Spacer(Modifier.height(8.dp))
            Btn("Cancel", quiet = true) { m.cancelSignIn() }
            // Once per sign-in: a rotation or a theme change recreates this screen, not the sign-in.
            LaunchedEffect(s.url) { if (m.browserOpenedFor != s.login) { m.browserOpenedFor = s.login; open(ctx, s.url) } }
        }
    }
}

// ---------- Signed in ----------

@Composable
fun Main(m: AppModel) {
    BackHandler(enabled = m.attachSheet || m.threadMenu || m.screen != Screen.Threads) {
        when {
            m.attachSheet -> m.attachSheet = false
            m.threadMenu -> m.threadMenu = false
            m.screen == Screen.Chat -> m.go(m.back)
            m.screen == Screen.MemoryFile -> m.go(Screen.Memory)
            m.screen == Screen.Model || m.screen == Screen.Permissions -> m.leaveAgentPage()
            m.screen in AGENT_PAGES -> m.go(Screen.Settings)
            else -> m.go(Screen.Threads)
        }
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (m.screen) {
                Screen.Inbox -> InboxScreen(m)
                Screen.Threads -> ThreadsScreen(m)
                Screen.New -> NewScreen(m)
                Screen.Chat -> ChatScreen(m, onMenu = { m.openThreadMenu() })
                Screen.Settings -> SettingsScreen(m)
                Screen.Memory -> MemoryScreen(m)
                Screen.MemoryFile -> MemoryFileScreen(m)
                Screen.Model -> ModelScreen(m)
                Screen.Permissions -> PermissionsScreen(m)
            }
        }
        if (m.screen == Screen.Threads || m.screen == Screen.New) Composer(m)
        if (m.screen != Screen.Chat && m.screen != Screen.Settings && m.screen !in AGENT_PAGES && m.screen != Screen.MemoryFile) Dock(m)
    }
}

/**
 * The one header every tab uses, so it can't drift: the page's title at the top left in Comfortaa,
 * and the account icon at the top right (it opens Settings, where the agents are). Settings puts a close button there.
 */
@Composable
fun Header(m: AppModel, title: String, trailing: (@Composable () -> Unit)? = null) {
    val c = T.c
    Row(
        Modifier.fillMaxWidth().height(60.dp).padding(start = 20.dp, end = 16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(title, T.big.copy(color = c.fg), Modifier.weight(1f), maxLines = 1)
        if (m.offline) Text("Offline", T.xs.copy(color = c.muted))
        if (trailing != null) trailing() else Round(44.dp, outlined = false, onClick = { m.go(Screen.Settings) }) {
            Glyph(Icons.account, it, 22.dp, Modifier.semantics { contentDescription = "Account settings" })
        }
    }
}

/** Two or more choices in one outlined pill, the current one on a tint (Active / All, Approvals / Done, the theme). */
@Composable
fun Segments(names: List<String>, current: Int, onPick: (Int) -> Unit, modifier: Modifier = Modifier) {
    val c = T.c
    Row(modifier.clip(Pill).border(1.dp, c.line, Pill).padding(3.dp)) {
        names.forEachIndexed { i, n ->
            Box(
                Modifier.height(30.dp).clip(Pill).background(if (i == current) c.tint2 else Color.Transparent).clickable { onPick(i) }.padding(horizontal = 14.dp),
                contentAlignment = Alignment.Center,
            ) { Text(n, T.sm.copy(color = if (i == current) c.fg else c.muted, fontWeight = FontWeight.Medium)) }
        }
    }
}

/** A plain text row (Settings' agent actions): opens a page on the web. */
@Composable
private fun TextRow(text: String, onClick: () -> Unit) =
    Text(text, T.sm.copy(color = T.c.fg, fontSize = 15.sp), Modifier.fillMaxWidth().clip(Block).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 11.dp), maxLines = 1)

/** One outlined pill across the width: Threads, Inbox, New thread. Icons only; the current one sits on a tint. */
@Composable
fun Dock(m: AppModel) {
    val c = T.c
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 10.dp).clip(Pill).border(1.dp, c.line, Pill).padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        DockSlot(m, Screen.Threads, "Threads", Icons.threads)
        DockSlot(m, Screen.Inbox, "Inbox", Icons.inbox, count = m.approvals.size)
        // A pen, so it isn't a second + beside the message box's.
        DockSlot(m, Screen.New, "New thread", Icons.rename)
    }
}

@Composable
fun RowScope.DockSlot(m: AppModel, s: Screen, label: String, icon: String, count: Int = 0) {
    val c = T.c
    val on = m.screen == s
    Box(
        Modifier.weight(1f).height(44.dp).clip(Pill).background(if (on) c.tint2 else Color.Transparent)
            .clickable(onClickLabel = label) { m.go(s) },
        contentAlignment = Alignment.Center,
    ) {
        Box {
            Glyph(icon, if (on) c.fg else c.muted, 22.dp)
            if (count > 0) Box(Modifier.align(Alignment.TopEnd).offset(x = 12.dp, y = (-7).dp)) {
                Box(Modifier.sizeIn(minWidth = 17.dp, minHeight = 17.dp).clip(Pill).background(c.fg).padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                    Text("$count", T.xs.copy(color = c.bg, fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.Medium))
                }
            }
        }
    }
}

/** Pull down to read the page again; the indicator is the shell's spiral, drawn as you pull and still while it reads. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Refreshable(m: AppModel, content: @Composable BoxScope.() -> Unit) {
    val c = T.c
    val state = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = m.refreshing, onRefresh = m::refresh, modifier = Modifier.fillMaxSize(), state = state,
        indicator = {
            val f = if (m.refreshing) 1f else state.distanceFraction.coerceIn(0f, 1f)
            if (f > 0f) Box(
                Modifier.align(Alignment.TopCenter)
                    .graphicsLayer { translationY = f * 64.dp.toPx() - 36.dp.toPx(); alpha = f }
                    .size(36.dp).clip(CircleShape).background(c.bg).border(1.dp, c.line, CircleShape),
                contentAlignment = Alignment.Center,
            ) { Spiral(c.fg, 18.dp, f) }
        },
        content = content,
    )
}

/** A list with nothing in it: the page's glyph, faint, and no sentence under it. */
@Composable
fun Empty(icon: String) {
    Box(Modifier.fillMaxWidth().padding(vertical = 72.dp), contentAlignment = Alignment.Center) { Glyph(icon, T.c.line, 40.dp) }
}

// ---------- Inbox ----------

@Composable
fun InboxScreen(m: AppModel) {
    LaunchedEffect(Unit) { m.refreshInbox() }
    Column(Modifier.fillMaxSize()) {
        Header(m, "Inbox")
        Segments(listOf("Approvals", "Done"), if (m.inboxDone) 1 else 0, { m.pickInboxTab(it == 1) }, Modifier.padding(start = 16.dp, top = 2.dp, bottom = 8.dp))
        Refreshable(m) {
            LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
                if (!m.inboxDone) {
                    if (m.approvals.isEmpty()) item { Empty(Icons.inbox) }
                    items(m.approvals, key = { it.uri }) { ApprovalRow(m, it, full = true) }
                } else {
                    if (m.answered.isEmpty()) item { Empty(Icons.done) }
                    items(m.answered, key = { "d" + it.uri }) { AnsweredRow(m, it) }
                }
            }
        }
    }
}

/** An approval request in the service's words: who asks and what, then Allow, Always allow (when offered) and Deny. */
@Composable
fun ApprovalRow(m: AppModel, a: Approval, full: Boolean) {
    val c = T.c
    var details by remember(a.uri) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.padding(vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.padding(top = 2.dp)) { Glyph(Icons.inbox, c.fg, 20.dp) }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                // The card as the web's Inbox has it: Approval request and when, who asks and what; tap it for the thread.
                Column(Modifier.let { if (a.thread != null) it.clickable { m.openApprovalThread(a) } else it }, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    if (full) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Approval request", T.label.copy(color = c.muted))
                        Text(age(a.createdAt), T.xs.copy(color = c.faint))
                        Spacer(Modifier.weight(1f))
                        if (a.thread != null) Glyph(Icons.forward, c.muted, 14.dp)
                    }
                    if (full) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(m.label(a.agent), T.name.copy(color = c.fg, fontSize = 17.sp, lineHeight = 22.sp), Modifier.weight(1f, fill = false), maxLines = 1)
                        a.allowedTag?.let { Tag(it) }
                    }
                    Text(a.question, T.md.copy(color = c.fg, fontSize = 15.sp, lineHeight = 21.sp))
                    if (full && a.sub.isNotBlank()) Text(a.sub, T.xs.copy(color = c.muted))
                }
                // Details fold, as on the web: the call's arguments under a toggle.
                if (full && a.details.isNotBlank()) {
                    Row(Modifier.clip(Pill).clickable { details = !details }.padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Details", T.xs.copy(color = c.muted))
                        Glyph(Icons.down, c.muted, 12.dp, Modifier.graphicsLayer { rotationZ = if (details) 180f else 0f })
                    }
                    if (details) Code(a.details)
                }
                ApprovalButtons(m, a, always = full, modifier = Modifier.padding(top = 4.dp))
            }
        }
        Hairline()
    }
}

/** A small outlined tag beside a heading, such as "Allowed 4 times". */
@Composable
fun Tag(text: String) = Box(Modifier.height(22.dp).clip(Pill).border(1.dp, T.c.line, Pill).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
    Text(text, T.xs.copy(color = T.c.muted), maxLines = 1)
}

/**
 * An approval's buttons: the service's link (a site draft's Preview), then Allow, Always allow when the request has a
 * rule to save, and Deny. When the service tags the request ("Allowed 4 times"), Always allow comes first, filled.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ApprovalButtons(m: AppModel, a: Approval, always: Boolean = true, modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    val alwaysLabel = a.alwaysLabel?.takeIf { always }
    val first = alwaysLabel != null && a.allowedTag != null
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        a.link?.let { (label, url) -> Btn(label) { open(ctx, url) } }
        if (first) Btn(alwaysLabel!!, primary = true) { m.answer(a, true, always = true) }
        Btn("Allow", primary = !first) { m.answer(a, true) }
        if (alwaysLabel != null && !first) Btn(alwaysLabel) { m.answer(a, true, always = true) }
        Btn("Deny", quiet = true) { m.answer(a, false) }
    }
}

@Composable
fun Code(text: String) = Text(text, T.code.copy(color = T.c.fg), Modifier.fillMaxWidth().clip(Block).background(T.c.code).padding(horizontal = 12.dp, vertical = 9.dp), maxLines = 8)

/** A request answered: the answer and when, who asked and what; tap it for its thread. */
@Composable
fun AnsweredRow(m: AppModel, d: Done) {
    val c = T.c
    Column(Modifier.fillMaxWidth().let { r -> d.thread?.let { t -> r.clickable { m.openFrom(d.agent, t) } } ?: r }) {
        Column(Modifier.padding(start = 32.dp, top = 14.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(d.answer, T.label.copy(color = c.muted))
                Text(age(d.at), T.xs.copy(color = c.faint))
            }
            Text(m.label(d.agent), T.name.copy(color = c.fg, fontSize = 17.sp, lineHeight = 22.sp), maxLines = 1)
            Text(d.question, T.md.copy(color = c.muted, fontSize = 15.sp, lineHeight = 21.sp))
            if (d.sub.isNotBlank()) Text(d.sub, T.xs.copy(color = c.faint))
        }
        Hairline()
    }
}

// ---------- Threads ----------

/** now, 12m, 2h, 1d, 1w. */
fun age(iso: String): String = try {
    val d = Duration.between(Instant.parse(iso), Instant.now())
    when {
        d.toMinutes() < 1 -> "now"
        d.toHours() < 1 -> "${d.toMinutes()}m"
        d.toDays() < 1 -> "${d.toHours()}h"
        d.toDays() < 7 -> "${d.toDays()}d"
        else -> "${d.toDays() / 7}w"
    }
} catch (_: Exception) {
    ""
}

@Composable
fun ThreadsScreen(m: AppModel) {
    val c = T.c
    val focus = remember { FocusRequester() }
    Column(Modifier.fillMaxSize()) {
        Header(m, "Threads")
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 2.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Segments(listOf("Active", "All", "Archived"), m.threadsTab, m::pickTab)
            Spacer(Modifier.weight(1f))
            Round(36.dp, onClick = { m.searchFor(if (m.search == null) "" else null) }) { Glyph(if (m.search == null) Icons.search else Icons.x, it, 18.dp) }
        }
        m.search?.let { q ->
            Box(Modifier.padding(horizontal = 16.dp).fillMaxWidth().height(44.dp).clip(Pill).border(1.dp, c.line, Pill).padding(horizontal = 16.dp), contentAlignment = Alignment.CenterStart) {
                if (q.isEmpty()) Text("Search threads", T.md.copy(color = c.muted, fontSize = 15.sp))
                BasicTextField(q, { m.searchFor(it) }, singleLine = true, textStyle = T.md.copy(color = c.fg, fontSize = 15.sp), cursorBrush = SolidColor(c.fg), modifier = Modifier.fillMaxWidth().focusRequester(focus))
            }
            LaunchedEffect(Unit) { focus.requestFocus() }
        }
        // A search is the service's (names and messages, archived ones too); the tabs filter what it listed.
        val q = m.search.orEmpty().trim()
        val shown = if (q.isNotEmpty() || m.threadsTab != 0) m.threads.toList() else m.threads.filter { it.active }
        Refreshable(m) {
            LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
                if (shown.isEmpty()) item {
                    if (m.threads.isEmpty() && m.threadsEmpty.isNotBlank()) Text(m.threadsEmpty, T.sm.copy(color = c.muted), Modifier.padding(vertical = 16.dp))
                    else Empty(Icons.threads)
                }
                // Date groups (Today, Yesterday, This week, Earlier) as the service sorts them into the phone's time zone.
                shown.forEachIndexed { i, t ->
                    if (q.isEmpty() && t.group.isNotBlank() && (i == 0 || shown[i - 1].group != t.group)) item(key = "g:${t.group}:$i") { Label(t.group, Modifier.padding(top = if (i == 0) 6.dp else 18.dp, bottom = 2.dp)) }
                    item(key = t.rkey) { ThreadRow(m, t) }
                }
            }
        }
    }
}

@Composable
fun ThreadRow(m: AppModel, t: ThreadInfo) {
    val c = T.c
    val state = t.state
    val word = t.stateLabel
    // Under the title: a search's excerpt, else the first message, unless it is the title already.
    val first = t.preview.lineSequence().firstOrNull().orEmpty().trim()
    val preview = t.excerpt.ifBlank { if (first == t.name.trim() || t.name.trim().startsWith(first.removeSuffix("…"))) "" else first }
    val second = buildAnnotatedString {
        if (word != null) withStyle(SpanStyle(color = c.fg, fontWeight = FontWeight.Medium)) { append(word) }
        if (word != null && preview.isNotBlank()) append(" · ")
        append(preview)
    }
    Column(Modifier.fillMaxWidth().clickable { m.openThread(t) }) {
        Row(Modifier.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                // The state glyph sits before the title when there is one; a row without one starts at the edge.
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (state == "running" || state == "waiting" || state == "failed") StateGlyph(state, 15.dp)
                    Text(t.name.ifBlank { "Untitled" }, T.md.copy(color = c.fg, fontSize = 15.sp, lineHeight = 21.sp), Modifier.weight(1f, fill = false), maxLines = 1)
                }
                if (second.isNotEmpty()) Text(second, T.xs.copy(color = c.muted, fontSize = 12.5.sp, lineHeight = 17.sp), maxLines = 1)
            }
            Text(age(t.updatedAt), T.xs.copy(color = c.faint), Modifier.padding(top = 3.dp))
        }
        Hairline()
    }
}

// ---------- New thread ----------

@Composable
fun NewScreen(m: AppModel) {
    val c = T.c
    val h = m.home
    Column(Modifier.fillMaxSize()) {
        Header(m, "New thread")
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp), verticalArrangement = Arrangement.Bottom) {
            h?.greeting?.takeIf { it.isNotBlank() }?.let { g ->
                item { Text(g, T.name.copy(color = c.fg), Modifier.padding(top = 16.dp, bottom = 12.dp)) }
            }
            h?.ideas?.let { ideas ->
                items(ideas.size) { i ->
                    val idea = ideas[i]
                    if (i > 0) Hairline()
                    Row(
                        Modifier.fillMaxWidth().clickable { m.openIdea(idea) }.padding(vertical = 13.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Glyph(if (idea.thread != null) Icons.threads else Icons.send, c.muted, 16.dp)
                        Column(Modifier.weight(1f)) {
                            Text(idea.text, T.sm.copy(color = c.fg, fontSize = 15.sp, lineHeight = 21.sp), maxLines = 2)
                            if (idea.sub.isNotBlank()) Text(idea.sub, T.xs.copy(color = c.muted), maxLines = 1)
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(8.dp)) }
        }
    }
}

// ---------- Thread ----------

@Composable
fun ChatScreen(m: AppModel, onMenu: () -> Unit) {
    val c = T.c
    val list = rememberLazyListState()
    val live = m.live
    val asking = m.approvals.firstOrNull { it.agent == m.agent && it.thread != null && it.thread == m.thread }
    val count = m.turns.size + (if (live != null || asking != null) 1 else 0) + m.queued.size
    LaunchedEffect(count, live?.partial, m.turns.lastOrNull()) { if (count > 0) list.animateScrollToItem(count - 1) }
    // The run's own turn: the entries after your last message, drawn open while it goes.
    val lastYou = m.turns.indexOfLast { it is Turn.User }
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Round(40.dp, onClick = { m.go(m.back) }) { Glyph(Icons.back, it, 20.dp) }
            Column(Modifier.weight(1f)) {
                Text(m.threadName.ifBlank { "New thread" }, T.name.copy(color = c.fg, fontSize = 17.sp, lineHeight = 22.sp), maxLines = 1)
                Text(listOfNotNull(m.agent?.let(m::label), m.activity).joinToString(" · "), T.xs.copy(color = c.muted), maxLines = 1)
            }
            if (m.offline) Text("Offline", T.xs.copy(color = c.muted))
            Round(40.dp, outlined = false, onClick = onMenu) { MoreGlyph(it, 20.dp) }
        }
        LazyColumn(
            Modifier.weight(1f).padding(horizontal = 18.dp), state = list,
            verticalArrangement = Arrangement.spacedBy(16.dp), contentPadding = PaddingValues(top = 4.dp, bottom = 12.dp),
        ) {
            if (m.hiddenLabel.isNotBlank()) item { Text(m.hiddenLabel, T.xs.copy(color = c.muted), Modifier.fillMaxWidth().padding(vertical = 4.dp), maxLines = 2) }
            items(m.turns.size) { i ->
                val going = live != null && i > lastYou
                // Reply actions go under the turn's last reply only, never under in-between lines.
                val final = !going && (i == m.turns.lastIndex || m.turns[i + 1] is Turn.User)
                when (val t = m.turns[i]) {
                    // Yours on the right; someone else's (a guest, another account) under their handle. Pictures as their count.
                    is Turn.User -> Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        t.from?.let { Text(it, T.xs.copy(color = c.muted), Modifier.padding(end = 6.dp), maxLines = 1) }
                        if (t.images > 0) Row(Modifier.padding(end = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Glyph(Icons.photo, c.muted, 15.dp)
                            if (t.images > 1) Text("${t.images}", T.xs.copy(color = c.muted))
                        }
                        if (t.text.isNotBlank()) Text(t.text, T.md.copy(color = c.fg, fontSize = 15.sp, lineHeight = 22.sp), Modifier.widthIn(max = 300.dp).clip(Panel).background(c.tint2).padding(horizontal = 14.dp, vertical = 9.dp))
                    }
                    is Turn.Routine -> Text("Routine · ${t.name}", T.sm.copy(color = c.muted))
                    is Turn.Task -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Task · ${t.title} · ${t.outcome}", T.sm.copy(color = c.muted))
                        if (t.reply.isNotBlank()) Markdown(t.reply)
                    }
                    is Turn.Agent -> AgentTurn(t, going, final, m)
                }
            }
            if (live != null || asking != null) item {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    asking?.let { InlineApproval(m, it) }
                    // What the agent is writing now, until getItems has it.
                    val said = (m.turns.lastOrNull() as? Turn.Agent)?.text?.trim().orEmpty()
                    if (live != null && live.partial.isNotBlank() && live.partial.trim() != said) Markdown(live.partial)
                    // The request above already says it waits on you; the line shows only while the agent works.
                    if (live != null && asking == null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Running(c.fg, 16.dp)
                        m.activity?.let { Text(it, T.sm.copy(color = c.muted)) }
                    }
                }
            }
            items(m.queued.size) { i -> QueuedBubble(m.queued[i].text) }
        }
        Composer(m, inThread = true, asking = asking != null)
    }
}

/** A message waiting for the run's next turn: your bubble, with Queued under it. */
@Composable
fun QueuedBubble(text: String) {
    val c = T.c
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(text, T.md.copy(color = c.muted, fontSize = 15.sp, lineHeight = 22.sp), Modifier.widthIn(max = 300.dp).clip(Panel).border(1.dp, c.line, Panel).padding(horizontal = 14.dp, vertical = 9.dp))
        Text("Queued", T.xs.copy(color = c.faint), Modifier.padding(end = 6.dp))
    }
}

/** The approval request in the thread, in the service's words, with its buttons. */
@Composable
fun InlineApproval(m: AppModel, a: Approval) {
    val c = T.c
    Column(Modifier.fillMaxWidth().clip(Panel).border(1.dp, c.line, Panel).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.padding(top = 1.dp)) { Glyph(Icons.inbox, c.fg, 18.dp) }
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Approval request", T.label.copy(color = c.muted))
                    a.allowedTag?.let { Tag(it) }
                }
                Text(a.question, T.md.copy(color = c.fg, fontSize = 15.sp, lineHeight = 21.sp))
                if (a.sub.isNotBlank()) Text(a.sub, T.xs.copy(color = c.muted))
            }
        }
        if (a.details.isNotBlank()) Code(a.details)
        ApprovalButtons(m, a)
    }
}

/**
 * What the agent said, after its work folded to a count that opens into every step, and why it stopped when it failed.
 * While its run goes (`going`) the steps are open and the running one is marked; Copy goes under the turn's last reply only.
 */
@Composable
fun AgentTurn(t: Turn.Agent, going: Boolean = false, final: Boolean = true, m: AppModel? = null) {
    val c = T.c
    // null until you open or close it: open while the run goes, folded after.
    var chosen by remember { mutableStateOf<Boolean?>(null) }
    val open = chosen ?: going
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (t.steps > 0) {
            val canOpen = t.calls.isNotEmpty()
            Row(
                Modifier.clip(Pill).let { if (canOpen) it.clickable { chosen = !open } else it }.padding(end = 6.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (t.calls.any { it.status == "running" }) Running(c.muted, 14.dp)
                else Glyph(if (t.calls.any { it.status == "failed" }) Icons.x else Icons.done, c.muted, 14.dp)
                // The service's fold line: the step running now or the latest, then "3 steps · 1 failed".
                if (t.stepsTitle.isNotBlank()) Text(t.stepsTitle, T.sm.copy(color = if (going) c.fg else c.muted), Modifier.weight(1f, fill = false), maxLines = 1)
                if (t.stepsLabel.isNotBlank()) Text(if (t.stepsTitle.isNotBlank()) "· ${t.stepsLabel}" else t.stepsLabel, T.sm.copy(color = c.muted), maxLines = 1)
                if (canOpen) Glyph(Icons.down, c.muted, 14.dp, Modifier.graphicsLayer { rotationZ = if (open) 180f else 0f })
            }
            AnimatedVisibility(open, enter = fadeIn(quick()) + expandVertically(quick()), exit = fadeOut(quick()) + shrinkVertically(quick())) {
                Column(Modifier.padding(start = 2.dp, top = 2.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    t.calls.forEach { CallRow(it) }
                }
            }
        }
        if (t.text.isNotBlank()) {
            Markdown(t.text)
            val grade = t.grade
            if (final || grade != null) {
                var showGrade by remember { mutableStateOf(false) }
                // 👍 or 👎 opens its question under the reply; null when closed.
                var verdict by remember { mutableStateOf<Boolean?>(null) }
                val words = m?.feedbackWords
                val ctx = LocalContext.current
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    if (final && t.message != null && words != null) {
                        Thumb(Icons.thumbUp, "Good reply", verdict == true) { verdict = if (verdict == true) null else true }
                        Thumb(Icons.thumbDown, "Bad reply", verdict == false) { verdict = if (verdict == false) null else false }
                    }
                    if (final) CopyButton(t.text)
                    if (final && t.message != null && m != null) Thumb(Icons.rename, "Correct", false) {
                        open(ctx, m.web("/correct?agent=${Uri.encode(m.agent.orEmpty())}&thread=${Uri.encode(m.thread.orEmpty())}&message=${Uri.encode(t.message)}"))
                    }
                    Spacer(Modifier.width(4.dp))
                    grade?.let { GradeTag(it, showGrade) { showGrade = !showGrade } }
                }
                val v = verdict
                if (v != null && words != null && m != null && t.message != null) FeedbackForm(if (v) words.good else words.bad, words.send, onCancel = { verdict = null }) { note ->
                    m.sendFeedback(t.message, v, note)
                    verdict = null
                }
                if (grade != null) AnimatedVisibility(showGrade, enter = fadeIn(quick()) + expandVertically(quick()), exit = fadeOut(quick()) + shrinkVertically(quick())) { GradeList(grade) }
            }
        }
        t.error?.let { Text(it, T.sm.copy(color = if (t.errorTone == "action") c.fg else c.muted)) }
    }
}

/** A round 28dp action under a reply: thumbs and Correct, ink when on. */
@Composable
fun Thumb(icon: String, label: String, on: Boolean, onClick: () -> Unit) {
    val c = T.c
    Box(
        Modifier.size(32.dp).clip(CircleShape).background(if (on) c.tint2 else Color.Transparent).clickable(onClickLabel = label, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Glyph(icon, if (on) c.fg else c.muted, 16.dp, Modifier.semantics { contentDescription = label }) }
}

/** 👍/👎's question and a note, as the chat asks it: Send feedback, or Cancel. */
@Composable
fun FeedbackForm(question: String, send: String, onCancel: () -> Unit, onSend: (String) -> Unit) {
    val c = T.c
    var note by remember { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    Column(Modifier.fillMaxWidth().clip(Panel).border(1.dp, c.line, Panel).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(question, T.sm.copy(color = c.fg))
        Box(Modifier.fillMaxWidth().heightIn(min = 72.dp).clip(Block).border(1.dp, c.line, Block).padding(horizontal = 12.dp, vertical = 10.dp)) {
            BasicTextField(note, { if (it.length <= 2000) note = it }, textStyle = T.md.copy(color = c.fg, fontSize = 15.sp), cursorBrush = SolidColor(c.fg), modifier = Modifier.fillMaxWidth().focusRequester(focus))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(send, primary = true) { onSend(note) }
            Btn("Cancel", quiet = true, onClick = onCancel)
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
}

/** A reply's grade as a tag beside Copy, as the web's phone layout has it: the check or X and the share passed; the arc while grading. */
@Composable
fun GradeTag(g: Grade, open: Boolean, onClick: () -> Unit) {
    val c = T.c
    val canOpen = !g.pending && (g.rows.isNotEmpty() || g.head.isNotBlank() || g.naTitles.isNotEmpty())
    Row(
        Modifier.height(28.dp).clip(Pill).border(1.dp, if (open) c.fg else c.line, Pill).let { if (canOpen) it.clickable(onClick = onClick) else it }.padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        when {
            g.pending -> Running(c.muted, 13.dp)
            g.passed != null -> Glyph(if (g.passed) Icons.done else Icons.x, c.fg, 13.dp)
        }
        Text(g.label, T.xs.copy(color = if (g.passed != null) c.fg else c.muted, fontWeight = FontWeight.Medium))
    }
}

/** The grade opened: its head, each grader with its mark, and the ones that didn't apply, folded. */
@Composable
fun GradeList(g: Grade) {
    val c = T.c
    var na by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(top = 2.dp).clip(Panel).border(1.dp, c.line, Panel).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Evals", T.label.copy(color = c.muted))
            if (g.head.isNotBlank()) Text(g.head, T.xs.copy(color = c.muted))
        }
        g.rows.forEach { r ->
            if (r.group) Text(r.text, T.xs.copy(color = c.muted), maxLines = 2)
            else Row(Modifier.padding(start = if (r.item) 12.dp else 0.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(Modifier.size(16.dp, 20.dp), contentAlignment = Alignment.Center) { Glyph(if (r.passed) Icons.done else Icons.x, if (r.passed) c.muted else c.fg, 14.dp) }
                Text(r.text, T.sm.copy(color = if (r.passed) c.muted else c.fg), Modifier.weight(1f))
            }
        }
        if (g.naTitles.isNotEmpty()) {
            Row(Modifier.clip(Pill).clickable { na = !na }.padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(g.naLabel, T.xs.copy(color = c.muted))
                Glyph(Icons.down, c.muted, 12.dp, Modifier.graphicsLayer { rotationZ = if (na) 180f else 0f })
            }
            if (na) g.naTitles.forEach { Text(it, T.xs.copy(color = c.faint), Modifier.padding(start = 12.dp)) }
        }
    }
}

/**
 * Copy under a reply: the reply's text as the agent wrote it, Markdown and all. The copy icon alone, then the check for a
 * moment (Cameron, 2026-12-16: no word); TalkBack reads Copy or Copied.
 */
@Composable
fun CopyButton(text: String) {
    val c = T.c
    val clip = LocalClipboardManager.current
    var copied by remember(text) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { kotlinx.coroutines.delay(1500); copied = false } }
    Box(
        Modifier.size(28.dp).clip(Pill).clickable(onClickLabel = "Copy") { clip.setText(AnnotatedString(text)); copied = true }
            .semantics { contentDescription = if (copied) "Copied" else "Copy" },
        contentAlignment = Alignment.Center,
    ) {
        Glyph(if (copied) Icons.done else Icons.copy, c.muted, 15.dp)
    }
}

/** One step of a finished turn on two lines: a dot (a ring when it failed) beside its whole title, the tool and computer under it. Tap for the call and its output. */
@Composable
fun CallRow(s: Call) {
    val c = T.c
    var open by remember(s) { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth().clickable { open = !open }.padding(vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.size(14.dp, 20.dp), contentAlignment = Alignment.Center) {
                when (s.status) {
                    "failed" -> Box(Modifier.size(7.dp).clip(CircleShape).border(1.5.dp, c.fg, CircleShape))
                    "running" -> Box(Modifier.size(6.dp).clip(CircleShape).background(c.fg))
                    else -> Box(Modifier.size(4.dp).clip(CircleShape).background(c.faint))
                }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(s.what.ifBlank { s.call }, T.sm.copy(color = if (s.status == "running") c.fg else c.muted))
                if (s.where.isNotBlank()) Text(s.where, T.xs.copy(color = c.faint))
            }
        }
        if (open) Column(Modifier.padding(start = 24.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (s.call.isNotBlank()) Code(s.call)
            s.output?.takeIf(String::isNotBlank)?.let { Code(it) }
        }
    }
}

/** ⋯ in a thread: Rename, and Stop while a run goes. */
@Composable
fun ThreadMenu(m: AppModel, close: () -> Unit) {
    val c = T.c
    var renaming by remember { mutableStateOf<String?>(null) }
    Box(Modifier.fillMaxSize().background(scrim).clickable(remember { MutableInteractionSource() }, null, onClick = close)) {
        val r = renaming
        if (r == null) {
            Column(
                Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(end = 12.dp, top = 58.dp).width(232.dp)
                    .clip(Panel).background(c.bg).border(1.dp, c.line, Panel).solid().padding(6.dp),
            ) {
                val ctx = LocalContext.current
                MenuRow(Icons.rename, "Rename") { renaming = m.threadName }
                MenuRow(Icons.archive, "Archive") { m.archive() }
                m.mark?.let { mk -> MenuRow(if (mk.marked) Icons.done else Icons.thumbUp, mk.label) { m.toggleMark() } }
                m.agent?.let { a -> MenuRow(Icons.settings, "Agent settings") { open(ctx, m.web("/agents/${Uri.encode(m.handle(a).ifBlank { a })}/settings")); close() } }
                if (m.live != null) MenuRow(null, "Stop") { m.stop(); close() }
            }
        } else {
            val focus = remember { FocusRequester() }
            Column(
                Modifier.align(Alignment.TopCenter).statusBarsPadding().imePadding().padding(horizontal = 16.dp, vertical = 58.dp).fillMaxWidth()
                    .clip(Panel).background(c.bg).border(1.dp, c.line, Panel).solid().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("Rename thread", T.name.copy(color = c.fg, fontSize = 17.sp))
                Box(Modifier.fillMaxWidth().height(44.dp).clip(Pill).border(1.dp, c.line, Pill).padding(horizontal = 16.dp), contentAlignment = Alignment.CenterStart) {
                    BasicTextField(
                        r, { renaming = it }, singleLine = true, textStyle = T.md.copy(color = c.fg, fontSize = 15.sp), cursorBrush = SolidColor(c.fg),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { m.rename(r); close() }),
                        modifier = Modifier.fillMaxWidth().focusRequester(focus),
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn("Save", primary = true) { m.rename(r); close() }
                    Btn("Cancel", quiet = true, onClick = close)
                }
                LaunchedEffect(Unit) { focus.requestFocus() }
            }
        }
    }
}

@Composable
private fun MenuRow(icon: String?, text: String, onClick: () -> Unit) {
    val c = T.c
    Row(
        Modifier.fillMaxWidth().clip(Block).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (icon != null) Glyph(icon, c.fg, 18.dp) else StopGlyph(c.fg, 18.dp)
        Text(text, T.sm.copy(color = c.fg))
    }
}

// ---------- Composer ----------

/**
 * The message box: a pill with + (attach), the text, the mic and send, each round button inset 6dp all round.
 * In a thread it spans the width; while a run goes, Stop takes Send's place until there's something to queue.
 */
@Composable
fun Composer(m: AppModel, inThread: Boolean = false, asking: Boolean = false) {
    val c = T.c
    val ctx = LocalContext.current
    val running = inThread && m.live != null
    // The service's placeholder (Message, Answer, Add to the queue); the voice states are this phone's own.
    val hint = when {
        m.recording -> "Listening"
        m.transcribing -> "Writing it down"
        inThread -> m.placeholder
        else -> m.home?.placeholder.orEmpty()
    }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { if (it) m.startRecording() }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        if (m.pictures.isNotEmpty()) Row(Modifier.padding(bottom = 8.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            m.pictures.forEach { p ->
                Box {
                    Image(p.preview, "Picture to send", Modifier.size(56.dp).clip(Block).border(1.dp, c.line, Block), contentScale = ContentScale.Crop)
                    Box(Modifier.align(Alignment.TopEnd).padding(3.dp).size(20.dp).clip(CircleShape).background(c.bg).clickable { m.removePicture(p) }, contentAlignment = Alignment.Center) {
                        Glyph(Icons.x, c.fg, 12.dp)
                    }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(Field).border(1.dp, if (asking) c.fg else c.line, Field).padding(6.dp),
            verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Round(36.dp, onClick = { m.openAttach() }) { Glyph(Icons.new, it, 18.dp) }
            Box(Modifier.weight(1f).heightIn(min = 36.dp).padding(start = 4.dp, top = 7.dp, bottom = 7.dp), contentAlignment = Alignment.CenterStart) {
                if (m.draft.isEmpty()) Text(hint, T.md.copy(color = c.muted, fontSize = 15.sp, lineHeight = 22.sp), maxLines = 1)
                BasicTextField(
                    value = m.draft, onValueChange = { m.draft = it },
                    textStyle = T.md.copy(color = c.fg, fontSize = 15.sp, lineHeight = 22.sp),
                    cursorBrush = SolidColor(c.fg), maxLines = 6, modifier = Modifier.fillMaxWidth(),
                )
            }
            val empty = m.draft.isBlank() && m.pictures.isEmpty()
            if (empty) Round(36.dp, filled = m.recording, outlined = false, onClick = {
                when {
                    m.recording -> m.stopRecording()
                    ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> m.startRecording()
                    else -> mic.launch(Manifest.permission.RECORD_AUDIO)
                }
            }) { Glyph(Icons.mic, if (m.transcribing) c.muted else it, 20.dp) }
            if (running && empty) {
                Round(36.dp, onClick = { m.stop() }) { StopGlyph(it, 18.dp) }
            } else {
                Round(36.dp, filled = !empty, outlined = empty, onClick = { m.send() }) { Glyph(Icons.send, if (empty) c.muted else it, 18.dp) }
            }
        }
    }
}

// ---------- Attach ----------

/** + : Camera and Photos, and which computer the thread works on (when there are any). */
@Composable
fun AttachSheet(m: AppModel) {
    val c = T.c
    val ctx = LocalContext.current
    var pickComputer by remember { mutableStateOf(false) }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(4)) { uris ->
        uris.forEach(m::addPicture)
        m.attachSheet = false
    }
    var shot by remember { mutableStateOf<Uri?>(null) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val u = shot
        if (ok && u != null) m.addPicture(u)
        m.attachSheet = false
    }
    if (m.attachSheet) Box(Modifier.fillMaxSize().background(scrim).clickable(remember { MutableInteractionSource() }, null) { m.attachSheet = false })
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(m.attachSheet, enter = slideInVertically(quick()) { it / 3 } + fadeIn(quick()), exit = slideOutVertically(quick()) { it / 3 } + fadeOut(quick())) {
            Column(
                Modifier.fillMaxWidth().clip(Sheet).background(c.bg).border(1.dp, c.line, Sheet).solid()
                    .navigationBarsPadding().padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Box(Modifier.align(Alignment.CenterHorizontally).size(width = 36.dp, height = 4.dp).clip(Pill).background(c.line))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Tile(Icons.camera, "Camera", Modifier.weight(1f)) {
                        val u = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", m.cameraFile())
                        shot = u
                        camera.launch(u)
                    }
                    Tile(Icons.photo, "Photos", Modifier.weight(1f)) {
                        photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }
                }
                // The agent's model and permissions, as the web's + menu has them; each opens its page.
                Column(Modifier.fillMaxWidth().clip(Panel).border(1.dp, c.line, Panel)) {
                    SheetRow(Icons.model, "Model", m.picker?.current?.name.orEmpty()) { m.openAgentPage(Screen.Model) }
                    Hairline()
                    SheetRow(Icons.shield, "Permissions", m.modes.firstOrNull { it.value == m.mode }?.label.orEmpty()) { m.openAgentPage(Screen.Permissions) }
                }
                if (m.computers.isNotEmpty()) {
                    Column(Modifier.fillMaxWidth().clip(Panel).border(1.dp, c.line, Panel)) {
                        Row(
                            Modifier.fillMaxWidth().clickable { pickComputer = !pickComputer }.padding(horizontal = 16.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Glyph(Icons.computer, c.fg, 20.dp)
                            Text("Computer", T.sm.copy(color = c.fg, fontSize = 15.sp), Modifier.weight(1f))
                            Text(m.computer ?: "None", T.sm.copy(color = c.muted), maxLines = 1)
                            Glyph(Icons.down, c.muted, 14.dp)
                        }
                        if (pickComputer) {
                            Hairline()
                            (listOf<Computer?>(null) + m.computers).forEach { pc ->
                                Row(
                                    Modifier.fillMaxWidth().clickable { m.computer = pc?.name; pickComputer = false }.padding(horizontal = 16.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(pc?.name ?: "None", T.sm.copy(color = c.fg), Modifier.weight(1f))
                                    if (pc != null && !pc.online) Text("Offline", T.xs.copy(color = c.muted))
                                    if (m.computer == pc?.name) Glyph(Icons.done, c.fg, 16.dp, Modifier.padding(start = 8.dp))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetRow(icon: String, label: String, value: String, onClick: () -> Unit) {
    val c = T.c
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Glyph(icon, c.fg, 20.dp)
        Text(label, T.sm.copy(color = c.fg, fontSize = 15.sp))
        Text(value, T.sm.copy(color = c.muted, textAlign = TextAlign.End), Modifier.weight(1f), maxLines = 1)
        Glyph(Icons.forward, c.muted, 14.dp)
    }
}

@Composable
private fun Tile(icon: String, label: String, modifier: Modifier, onClick: () -> Unit) {
    val c = T.c
    Column(
        modifier.height(88.dp).clip(Panel).border(1.dp, c.line, Panel).clickable(onClick = onClick).padding(14.dp),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Glyph(icon, c.fg, 22.dp)
        Text(label, T.sm.copy(color = c.fg, fontWeight = FontWeight.Medium))
    }
}

// ---------- Settings ----------

@Composable
fun SettingsScreen(m: AppModel) {
    val c = T.c
    val ctx = LocalContext.current
    val s = m.session
    Column(Modifier.fillMaxSize()) {
        Header(m, "Settings") { Round(36.dp, onClick = { m.go(Screen.Threads) }) { Glyph(Icons.x, it, 18.dp) } }
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
            item {
                Column(Modifier.padding(top = 8.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(s?.handle.orEmpty(), T.name.copy(color = c.fg), maxLines = 1)
                    s?.credit?.let { Text(it, T.sm.copy(color = c.muted)) }
                }
            }
            s?.let { session ->
                item { Label("Agents", Modifier.padding(bottom = 6.dp)) }
                items(session.agents, key = { "agent:$it" }) { a ->
                    Column(
                        Modifier.fillMaxWidth().clip(Block).background(if (a == m.agent) c.tint else Color.Transparent)
                            .clickable { m.selectAgent(a); m.go(Screen.Threads) }.padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        Text(m.label(a), T.name.copy(color = c.fg, fontSize = 17.sp, lineHeight = 22.sp), maxLines = 1)
                        val h = m.handle(a)
                        if (h.isNotBlank()) Text(h, T.xs.copy(color = c.muted), maxLines = 1)
                    }
                }
                item {
                    Column(Modifier.padding(top = 4.dp, bottom = 24.dp)) {
                        TextRow("New agent") { open(ctx, m.web("/agents/new")) }
                    }
                }
                m.agent?.let { a ->
                    item { Label(m.label(a), Modifier.padding(bottom = 4.dp)) }
                    item { ValueRow(Icons.model, "Model", m.picker?.current?.name.orEmpty()) { m.go(Screen.Model) } }
                    item { ValueRow(Icons.shield, "Permissions", m.modes.firstOrNull { it.value == m.mode }?.label.orEmpty()) { m.go(Screen.Permissions) } }
                    item { ValueRow(Icons.memory, "Memory", "") { m.go(Screen.Memory) } }
                    item { LinkRow(Icons.settings, "More settings") { open(ctx, m.web("/agents/${Uri.encode(m.handle(a).ifBlank { a })}/settings")) } }
                    item { Spacer(Modifier.height(24.dp)) }
                }
            }
            item { Label("App", Modifier.padding(bottom = 4.dp)) }
            item { SwitchRow(Icons.bell, "Notify on approval requests", m.notifyApprovals, m::pickNotifyApprovals) }
            item { SwitchRow(Icons.bell, "Notify when a reply is ready", m.notifyReplies, m::pickNotifyReplies) }
            item {
                Column {
                    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        Glyph(Icons.theme, c.fg, 20.dp)
                        Text("Theme", T.sm.copy(color = c.fg, fontSize = 15.sp), Modifier.weight(1f))
                        val modes = listOf("system" to "System", "light" to "Light", "dark" to "Dark")
                        Segments(modes.map { it.second }, modes.indexOfFirst { it.first == m.theme }, { m.pickTheme(modes[it].first) })
                    }
                    Hairline()
                }
            }
            item { Label("Account", Modifier.padding(top = 24.dp, bottom = 4.dp)) }
            item { LinkRow(Icons.key, "Models and keys") { open(ctx, m.web("/settings/models")) } }
            item { LinkRow(Icons.external, "Open Languid on the web") { open(ctx, m.web("/")) } }
            item {
                Column {
                    Row(Modifier.fillMaxWidth().clickable { m.signOut() }.padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        Glyph(Icons.out, c.fg, 20.dp)
                        Text("Sign out", T.sm.copy(color = c.fg, fontSize = 15.sp), Modifier.weight(1f))
                        Text(BuildInfo.VERSION, T.xs.copy(color = c.faint))
                    }
                    Hairline()
                }
            }
        }
    }
}

/** The pages under Settings for the current agent; back goes to Settings. */
val AGENT_PAGES = setOf(Screen.Memory, Screen.Model, Screen.Permissions)

/** A row that opens a page: icon, name, its current value, and a chevron. */
@Composable
private fun ValueRow(icon: String, text: String, value: String, onClick: () -> Unit) {
    val c = T.c
    Column {
        Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Glyph(icon, c.fg, 20.dp)
            Text(text, T.sm.copy(color = c.fg, fontSize = 15.sp))
            Text(value, T.sm.copy(color = c.muted, textAlign = TextAlign.End), Modifier.weight(1f), maxLines = 1)
            Glyph(Icons.forward, c.muted, 16.dp)
        }
        Hairline()
    }
}

/** A page under Settings: back, then the title in the header's place. */
@Composable
private fun SubHeader(title: String, sub: String = "", onBack: () -> Unit) {
    val c = T.c
    Row(Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Round(40.dp, onClick = onBack) { Glyph(Icons.back, it, 20.dp) }
        Column(Modifier.weight(1f)) {
            Text(title, T.name.copy(color = c.fg, fontSize = 17.sp, lineHeight = 22.sp), maxLines = 1)
            if (sub.isNotBlank()) Text(sub, T.xs.copy(color = c.muted), maxLines = 1)
        }
    }
}

@Composable
private fun Loading() = Box(Modifier.fillMaxWidth().padding(top = 48.dp), contentAlignment = Alignment.Center) { Running(T.c.muted, 20.dp) }

/** "1,234": counts as the web's memory page writes them. */
private fun group(n: Int) = "%,d".format(n)

/** The agent's memory files as the web's Memory page lists them: Pinned, then Not pinned; tap one to read it. */
@Composable
fun MemoryScreen(m: AppModel) {
    val c = T.c
    val ctx = LocalContext.current
    val a = m.agent ?: return
    val files = m.files
    Column(Modifier.fillMaxSize()) {
        SubHeader("Memory", m.label(a)) { m.go(Screen.Settings) }
        if (files == null) Loading() else LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
            val (pinned, rest) = files.partition { it.pinned }
            if (m.filesSummary.isNotBlank()) item { Text(m.filesSummary, T.sm.copy(color = c.muted), Modifier.padding(top = 4.dp, bottom = 16.dp)) }
            // An empty section is left out, not described.
            if (pinned.isNotEmpty()) item { Label("Pinned", Modifier.padding(bottom = 4.dp)) }
            items(pinned, key = { "p:${it.path}" }) { FileRow(m, it) }
            if (rest.isNotEmpty()) item { Label("Not pinned", Modifier.padding(top = if (pinned.isEmpty()) 0.dp else 24.dp, bottom = 4.dp)) }
            items(rest, key = { "r:${it.path}" }) { FileRow(m, it) }
            if (files.isEmpty()) item { Empty(Icons.memory) }
            item { Spacer(Modifier.height(16.dp)) }
            item { LinkRow(Icons.rename, "Edit on the web") { open(ctx, m.web("/agents/${Uri.encode(m.handle(a).ifBlank { a })}/memory")) } }
        }
    }
}

@Composable
private fun FileRow(m: AppModel, f: MemoryFile) {
    val c = T.c
    Column {
        Row(Modifier.fillMaxWidth().clickable { m.openFile(f) }.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.padding(top = 1.dp)) { Glyph(if (f.pinned) Icons.pin else Icons.book, c.fg, 18.dp) }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(f.name, T.sm.copy(color = c.fg), Modifier.weight(1f, fill = false), maxLines = 1)
                    if (f.readOnly) LockTag()
                }
                if (f.description.isNotBlank()) Text(f.description, T.xs.copy(color = c.muted), maxLines = 2)
            }
            Text(group(f.chars), T.xs.copy(color = c.muted), Modifier.padding(top = 2.dp))
        }
        Hairline()
    }
}

/** The web's "Languid" tag on a file Languid writes. */
@Composable
private fun LockTag() = Row(Modifier.height(22.dp).clip(Pill).border(1.dp, T.c.line, Pill).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
    Glyph(Icons.lock, T.c.muted, 12.dp)
    Text("Languid", T.xs.copy(color = T.c.muted), maxLines = 1)
}

/** One memory file in full, selectable. */
@Composable
fun MemoryFileScreen(m: AppModel) {
    val c = T.c
    val f = m.file ?: return
    val text = m.fileText
    Column(Modifier.fillMaxSize()) {
        SubHeader(f.name, m.agent?.let(m::label).orEmpty()) { m.go(Screen.Memory) }
        if (text == null) Loading() else LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp), contentPadding = PaddingValues(top = 4.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (f.description.isNotBlank()) item { Text(f.description, T.sm.copy(color = c.muted)) }
            item {
                if (text.isNotBlank()) SelectionContainer { Text(text, T.code.copy(color = c.fg), Modifier.fillMaxWidth().clip(Block).background(c.code).padding(horizontal = 12.dp, vertical = 10.dp)) }
            }
        }
    }
}

/** The service's model menu: the current model's reasoning, then Favorites, Languid, Recent and All models. */
@Composable
fun ModelScreen(m: AppModel) {
    val c = T.c
    val a = m.agent ?: return
    val p = m.picker
    Column(Modifier.fillMaxSize()) {
        SubHeader("Model", m.label(a)) { m.leaveAgentPage() }
        if (p == null) Loading() else LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
            if (p.current.levels.isNotEmpty()) {
                item { Label("Reasoning", Modifier.padding(top = 4.dp, bottom = 8.dp)) }
                item { Chips(p.current.levels, p.current.reasoning) { m.pickModel(null, it) } }
            }
            p.groups.forEach { (label, models) ->
                item { Label(label, Modifier.padding(top = 20.dp, bottom = 4.dp)) }
                items(models, key = { "$label:${it.provider}/${it.id}" }) { md ->
                    val on = md.provider == p.current.provider && md.id == p.current.id
                    Choice(md.name, md.provider, on) { if (!on) m.pickModel(md) }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Chips(values: List<String>, current: String?, onPick: (String) -> Unit) {
    val c = T.c
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        values.forEach { v ->
            val on = v == current
            Box(Modifier.height(32.dp).clip(Pill).background(if (on) c.tint2 else Color.Transparent).border(1.dp, if (on) c.fg else c.line, Pill).clickable { onPick(v) }.padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                Text(v.replaceFirstChar { it.uppercase() }, T.sm.copy(color = if (on) c.fg else c.muted))
            }
        }
    }
}

/** One choice in a list: its name and a line under it, the current one on a tint with a check. */
@Composable
private fun Choice(name: String, sub: String, on: Boolean, onClick: () -> Unit) {
    val c = T.c
    Row(
        Modifier.fillMaxWidth().clip(Block).background(if (on) c.tint else Color.Transparent).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, T.sm.copy(color = c.fg, fontSize = 15.sp), maxLines = 1)
            if (sub.isNotBlank()) Text(sub, T.xs.copy(color = c.muted), maxLines = 1)
        }
        if (on) Glyph(Icons.done, c.fg, 18.dp)
    }
}

/** The agent's permissions mode, saved on the service: Ask first, Auto or Allow all. */
@Composable
fun PermissionsScreen(m: AppModel) {
    val a = m.agent ?: return
    Column(Modifier.fillMaxSize()) {
        SubHeader("Permissions", m.label(a)) { m.leaveAgentPage() }
        if (m.mode == null) Loading() else Column(Modifier.padding(horizontal = 20.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            m.modes.forEach { md -> Choice(md.label, md.note, m.mode == md.value) { m.pickMode(md.value) } }
        }
    }
}

@Composable
private fun SwitchRow(icon: String, text: String, on: Boolean, set: (Boolean) -> Unit) {
    val c = T.c
    Column {
        Row(Modifier.fillMaxWidth().clickable { set(!on) }.padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Glyph(icon, c.fg, 20.dp)
            Text(text, T.sm.copy(color = c.fg, fontSize = 15.sp), Modifier.weight(1f))
            // A thin pill with a round knob: ink when on.
            Box(Modifier.size(width = 40.dp, height = 24.dp).clip(Pill).background(if (on) c.fg else Color.Transparent).border(1.dp, if (on) c.fg else c.line, Pill).padding(3.dp)) {
                Box(Modifier.align(if (on) Alignment.CenterEnd else Alignment.CenterStart).size(16.dp).clip(CircleShape).background(if (on) c.bg else c.line))
            }
        }
        Hairline()
    }
}

@Composable
private fun LinkRow(icon: String, text: String, onClick: () -> Unit) {
    val c = T.c
    Column {
        Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Glyph(icon, c.fg, 20.dp)
            Text(text, T.sm.copy(color = c.fg, fontSize = 15.sp), Modifier.weight(1f))
            Glyph(Icons.external, c.muted, 16.dp)
        }
        Hairline()
    }
}
