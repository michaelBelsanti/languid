package ai.languid.android

import android.content.Intent
import android.net.Uri
import android.Manifest
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel

private val Pill = RoundedCornerShape(999.dp)
private val Panel = RoundedCornerShape(18.dp)
private val Block = RoundedCornerShape(12.dp)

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
    Box(Modifier.fillMaxSize().background(c.bg).systemBarsPadding().imePadding()) {
        if (!m.signedIn) SignIn(m) else Main(m)
        m.error?.let { ErrorLine(it) { m.error = null } }
    }
}

// ---------- Controls (Foot and shell: pills at 32dp, one filled per place) ----------

@Composable
fun Btn(text: String, primary: Boolean = false, quiet: Boolean = false, onClick: () -> Unit) {
    val c = T.c
    val mod = Modifier.height(32.dp).clip(Pill).let {
        when {
            primary -> it.background(c.fg)
            quiet -> it
            else -> it.border(1.dp, c.muted, Pill)
        }
    }.clickable(onClick = onClick).padding(horizontal = if (quiet) 8.dp else 14.dp)
    Box(mod, contentAlignment = Alignment.Center) {
        Text(text, T.sm.copy(color = if (primary) c.bg else c.fg))
    }
}

@Composable
fun Text(text: String, style: TextStyle, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE) =
    androidx.compose.foundation.text.BasicText(text, modifier, style, maxLines = maxLines, overflow = TextOverflow.Ellipsis)

@Composable
fun Label(text: String, modifier: Modifier = Modifier) = Text(text.uppercase(), T.label.copy(color = T.c.muted), modifier)

@Composable
fun Hairline() = Box(Modifier.fillMaxWidth().height(1.dp).background(T.c.hair))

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

// ---------- Sign in ----------

@Composable
fun SignIn(m: AppModel) {
    val c = T.c
    val ctx = LocalContext.current
    val s = m.signIn
    Column(Modifier.fillMaxSize().padding(28.dp), verticalArrangement = Arrangement.Center) {
        Text("Languid", T.title.copy(color = c.fg, fontSize = 44.sp, lineHeight = 48.sp))
        Spacer(Modifier.height(32.dp))
        if (s == null) {
            Btn("Sign in", primary = true) { m.beginSignIn() }
        } else {
            Label("Code")
            Spacer(Modifier.height(8.dp))
            Text(s.code, T.title.copy(color = c.fg, fontFamily = Mono, letterSpacing = 4.sp))
            Spacer(Modifier.height(20.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Open sign-in page", primary = true) { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(s.url))) }
                Btn("Cancel", quiet = true) { m.signOut() }
            }
            LaunchedEffect(s.url) { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(s.url))) }
        }
    }
}

// ---------- Signed in ----------

@Composable
fun Main(m: AppModel) {
    BackHandler(enabled = m.switcher || m.screen != Screen.Home) {
        if (m.switcher) m.switcher = false else m.screen = if (m.screen == Screen.Chat) Screen.Threads else Screen.Home
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (m.screen) {
                Screen.Home -> HomeScreen(m)
                Screen.Inbox -> InboxScreen(m)
                Screen.Threads -> ThreadsScreen(m)
                Screen.Chat -> ChatScreen(m)
            }
        }
        if (m.screen == Screen.Home || m.screen == Screen.Chat) Composer(m)
        Dock(m)
    }
    if (m.switcher) Switcher(m)
}

@Composable
fun Badge(text: String) {
    val c = T.c
    Box(Modifier.height(22.dp).clip(Pill).background(c.bg).border(1.dp, c.line, Pill).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
        Text(text, T.xs.copy(color = c.muted))
    }
}

@Composable
fun Dock(m: AppModel) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
        DockSlot(m.screen == Screen.Home, { m.switcher = false; m.screen = Screen.Home }) { Glyph(Icons.home, it, 24.dp) }
        DockSlot(m.screen == Screen.Inbox, { m.switcher = false; m.screen = Screen.Inbox }, count = m.approvals.size) { AskGlyph(it, 24.dp) }
        DockSlot(m.screen == Screen.Threads, { m.switcher = false; m.loadThreads(); m.screen = Screen.Threads }) { ThreadsGlyph(it, 24.dp) }
        DockSlot(false, { m.switcher = false; m.newThread() }) { Glyph(Icons.compose, it, 22.dp) }
    }
}

@Composable
fun DockSlot(on: Boolean, onClick: () -> Unit, count: Int = 0, padH: Dp = 0.dp, icon: @Composable (androidx.compose.ui.graphics.Color) -> Unit) {
    val c = T.c
    Box(
        Modifier.height(44.dp).widthIn(min = 52.dp).clip(Pill).background(if (on) c.tint2 else c.bg).clickable(onClick = onClick).padding(horizontal = padH),
        contentAlignment = Alignment.Center,
    ) {
        icon(if (on) c.fg else c.muted)
        if (count > 0) Box(Modifier.align(Alignment.TopEnd).padding(top = 5.dp, end = 8.dp)) {
            Box(Modifier.sizeIn(minWidth = 16.dp, minHeight = 16.dp).clip(Pill).background(c.bg).border(1.dp, c.line, Pill).padding(horizontal = 3.dp), contentAlignment = Alignment.Center) {
                Text("$count", T.xs.copy(color = c.fg, fontSize = 10.sp))
            }
        }
    }
}

/** The page header on every signed-in screen: the agent's name opens the switcher, as on the web. */
@Composable
fun AgentHeader(m: AppModel, sub: String = "", onBack: (() -> Unit)? = null) {
    val c = T.c
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = if (onBack != null) 14.dp else 20.dp, end = 14.dp, top = 8.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        onBack?.let { back ->
            Box(Modifier.size(40.dp).clip(CircleShape).border(1.dp, c.line, CircleShape).clickable(onClick = back), contentAlignment = Alignment.Center) { Glyph(Icons.back, c.fg, 18.dp) }
        }
        Column(Modifier.weight(1f)) {
            Row(
                Modifier.clip(Block).clickable { m.switcher = !m.switcher }.padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(m.agent?.let(m::label) ?: "Agents", T.name.copy(color = c.fg, fontSize = 22.sp, lineHeight = 28.sp), Modifier.weight(1f, fill = false), maxLines = 1)
                Glyph(Icons.down, c.muted, 12.dp)
            }
            if (sub.isNotBlank()) Text(sub, T.xs.copy(color = c.muted), maxLines = 1)
        }
        if (m.offline) Badge("Offline")
    }
}

@Composable
fun HomeScreen(m: AppModel) {
    Column(Modifier.fillMaxSize()) {
    AgentHeader(m)
    Refreshable(m) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
        if (m.approvals.isNotEmpty()) {
            item {
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Label("Needs you · ${m.approvals.size}", Modifier.weight(1f))
                    Btn("Open Inbox") { m.screen = Screen.Inbox }
                }
            }
            items(m.approvals.take(3), key = { "a" + it.uri }) { ApprovalRow(m, it, compact = true) }
        }
        item { Label("Threads", Modifier.padding(top = 18.dp, bottom = 4.dp)) }
        items(m.threads.take(6), key = { "t" + it.rkey }) { ThreadRow(m, it) }
    }
    }
    }
}

@Composable
fun InboxScreen(m: AppModel) {
    LaunchedEffect(Unit) { m.refreshInbox() }
    Column(Modifier.fillMaxSize()) {
    AgentHeader(m)
    Refreshable(m) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
        item { Label("Inbox", Modifier.padding(top = 6.dp, bottom = 4.dp)) }
        if (m.approvals.isEmpty()) item { Empty("Nothing waiting") }
        items(m.approvals, key = { it.uri }) { ApprovalRow(m, it, compact = false) }
    }
    }
    }
}

/** Pull down to read the page again; the indicator is the shell's spiral, drawn as you pull. */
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
            ) { if (m.refreshing) Running(c.fg, 18.dp) else Spiral(c.fg, 18.dp, 0.36f + 0.64f * f) }
        },
        content = content,
    )
}

@Composable
fun Empty(text: String) = Text(text, T.md.copy(color = T.c.muted), Modifier.padding(vertical = 24.dp))

@Composable
fun ApprovalRow(m: AppModel, a: Approval, compact: Boolean) {
    val c = T.c
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.padding(top = 2.dp)) { AskGlyph(c.fg, 20.dp) }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(a.question, T.md.copy(color = c.fg, fontSize = 15.sp), Modifier.clickable { m.openApprovalThread(a) })
                if (!compact) {
                    if (a.sub.isNotBlank()) Text(a.sub, T.xs.copy(color = c.muted))
                    if (a.details.isNotBlank()) Text(a.details, T.code.copy(color = c.fg), Modifier.fillMaxWidth().clip(Block).background(c.code).padding(horizontal = 12.dp, vertical = 9.dp), maxLines = 8)
                }
                Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn("Allow", primary = true) { m.answer(a, true) }
                    if (!compact) a.alwaysLabel?.let { label -> Btn(label) { m.answer(a, true, always = true) } }
                    Btn("Deny", quiet = true) { m.answer(a, false) }
                }
            }
        }
        Hairline()
    }
}

@Composable
fun ThreadsScreen(m: AppModel) {
    Column(Modifier.fillMaxSize()) {
    AgentHeader(m)
    Refreshable(m) {
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
        item { Label("Threads", Modifier.padding(top = 6.dp, bottom = 4.dp)) }
        if (m.threads.isEmpty()) item { Empty("No threads") }
        items(m.threads, key = { it.rkey }) { ThreadRow(m, it) }
    }
    }
    }
}

@Composable
fun ThreadRow(m: AppModel, t: ThreadInfo) {
    val c = T.c
    val waiting = m.approvals.any { it.agent == m.agent && it.thread == t.rkey }
    val running = m.live != null && m.thread == t.rkey
    Column(Modifier.fillMaxWidth().clickable { m.openThread(t) }) {
        Row(Modifier.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
                when {
                    waiting -> AskGlyph(c.fg, 20.dp)
                    running -> Running(c.fg, 18.dp)
                }
            }
            Text(t.name.ifBlank { "Untitled" }, T.md.copy(color = c.fg, fontSize = 15.sp), Modifier.weight(1f), maxLines = 1)
        }
        Hairline()
    }
}

@Composable
fun ChatScreen(m: AppModel) {
    val c = T.c
    val list = rememberLazyListState()
    val count = m.turns.size + (if (m.live != null) 1 else 0)
    LaunchedEffect(count, m.live?.partial) { if (count > 0) list.animateScrollToItem(count - 1) }
    Column(Modifier.fillMaxSize()) {
        AgentHeader(m, sub = m.threadName, onBack = { m.screen = Screen.Threads })
        LazyColumn(Modifier.weight(1f).padding(horizontal = 18.dp), state = list, verticalArrangement = Arrangement.spacedBy(14.dp), contentPadding = PaddingValues(vertical = 8.dp)) {
            items(m.turns.size) { i ->
                when (val t = m.turns[i]) {
                    is Turn.User -> Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                        Text(t.text, T.md.copy(color = c.fg, fontSize = 15.sp), Modifier.widthIn(max = 300.dp).clip(Panel).background(c.tint2).padding(horizontal = 14.dp, vertical = 9.dp))
                    }
                    is Turn.Routine -> Text("Routine · ${t.name}", T.sm.copy(color = c.muted))
                    is Turn.Task -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Task · ${t.title} · ${t.outcome}", T.sm.copy(color = c.muted))
                        if (t.reply.isNotBlank()) Markdown(t.reply)
                    }
                    is Turn.Agent -> AgentTurn(t.text, t.steps, t.error)
                }
            }
            m.live?.let { l ->
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (l.waiting != null) AskGlyph(c.fg, 16.dp) else Running(c.fg, 14.dp)
                            Text(
                                when {
                                    l.waiting != null -> "Needs you"
                                    l.steps > 0 -> "${l.steps} steps"
                                    else -> "Thinking"
                                },
                                T.sm.copy(color = c.muted),
                            )
                        }
                        if (l.waiting != null) {
                            m.approvals.firstOrNull { it.thread == m.thread }?.let { ApprovalRow(m, it, compact = false) }
                        }
                        if (l.partial.isNotBlank()) Markdown(l.partial)
                    }
                }
            }
        }
    }
}

@Composable
fun AgentTurn(text: String, steps: Int, error: String? = null) {
    val c = T.c
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (steps > 0) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Glyph(Icons.done, c.muted, 14.dp)
            Text(if (steps == 1) "1 step" else "$steps steps", T.sm.copy(color = c.muted))
        }
        if (text.isNotBlank()) Markdown(text)
        error?.let { Text(it, T.sm.copy(color = c.muted)) }
    }
}

@Composable
fun Composer(m: AppModel) {
    val c = T.c
    val asking = m.screen == Screen.Chat && m.live?.waiting != null
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).clip(Panel).border(1.dp, if (asking) c.fg else c.line, Panel).padding(6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(Modifier.weight(1f).padding(start = 10.dp, top = 8.dp, bottom = 8.dp)) {
            if (m.draft.isEmpty()) Text("Message ${m.agent?.let(m::label).orEmpty()}", T.md.copy(color = c.muted, fontSize = 15.sp))
            BasicTextField(
                value = m.draft, onValueChange = { m.draft = it },
                textStyle = T.md.copy(color = c.fg, fontSize = 15.sp),
                cursorBrush = SolidColor(c.fg), maxLines = 6, modifier = Modifier.fillMaxWidth(),
            )
        }
        val running = m.screen == Screen.Chat && m.live != null
        Box(
            Modifier.size(36.dp).clip(CircleShape).background(c.fg).clickable { if (running) m.stop() else m.send() },
            contentAlignment = Alignment.Center,
        ) { Glyph(if (running) Icons.stop else Icons.send, c.bg, 18.dp) }
    }
}

@Composable
fun Switcher(m: AppModel) {
    val c = T.c
    val s = m.session ?: return
    Box(Modifier.fillMaxSize().background(if (c.dark) androidx.compose.ui.graphics.Color(0x80000000) else androidx.compose.ui.graphics.Color(0x38000000)).clickable { m.switcher = false }) {
        Column(
            Modifier.align(Alignment.TopCenter).padding(start = 12.dp, end = 12.dp, top = 60.dp)
                .clip(Panel).background(c.bg).border(1.dp, c.line, Panel).clickable(enabled = false) {}.padding(16.dp),
        ) {
            Label("Agents", Modifier.padding(bottom = 4.dp))
            s.agents.forEach { a ->
                val current = a == m.agent
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(if (current) c.tint else c.bg).clickable { m.selectAgent(a) }.padding(horizontal = 8.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(m.label(a), T.name.copy(color = c.fg, fontSize = 17.sp))
                        val h = m.handle(a)
                        if (h.isNotBlank()) Text(h, T.xs.copy(color = c.muted))
                    }
                    when {
                        current -> Glyph(Icons.done, c.muted, 18.dp)
                        m.approvals.any { it.agent == a } -> AskGlyph(c.muted, 18.dp)
                    }
                }
            }
            Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Sign out", quiet = true) { m.switcher = false; m.signOut() }
            }
        }
    }
}
