package ai.languid.android

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.util.Base64
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.TimeZone

enum class Screen { Threads, Inbox, New, Chat, Settings, Memory, MemoryFile, Model, Permissions }

/** A run being followed: its reply so far, as getRun streams it. Its steps are drawn from getItems, never twice. */
data class Live(val run: String, val thread: String, val partial: String = "")

/** A picture waiting to go with the next message. */
data class Attached(val picture: Picture, val preview: ImageBitmap)

class AppModel(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)
    private var client: Client? = null
    private val ctx get() = getApplication<Application>()
    /** Where a tapped notification asked to go, until the session has loaded. */
    private var pendingOpen: Pair<String, String?>? = null

    var signIn by mutableStateOf<LoginStart?>(null); private set
    var signedIn by mutableStateOf(false); private set
    var session by mutableStateOf<Session?>(null); private set
    var agent by mutableStateOf<String?>(null); private set
    var screen by mutableStateOf(Screen.Threads)
    /** The page a thread was opened from, for its back button. */
    var back by mutableStateOf(Screen.Threads); private set
    var attachSheet by mutableStateOf(false)
    val threads = mutableStateListOf<ThreadInfo>()
    /** What Threads shows when there are none, in the service's words. */
    var threadsEmpty by mutableStateOf(""); private set
    val approvals = mutableStateListOf<Approval>()
    /** The Inbox's Done: every agent's answered requests, newest first, from the service. */
    val answered = mutableStateListOf<Done>()
    var home by mutableStateOf<Home?>(null); private set
    var thread by mutableStateOf<String?>(null); private set
    var threadName by mutableStateOf(""); private set
    val turns = mutableStateListOf<Turn>()
    /** How many older entries getItems left out of the open thread. */
    var hidden by mutableStateOf(0); private set
    /** What the open thread says about its run (Working, Waiting for approval), and the message box's placeholder there. */
    var activity by mutableStateOf<String?>(null); private set
    var placeholder by mutableStateOf(""); private set
    var live by mutableStateOf<Live?>(null); private set
    /** Messages sent while the run goes, as the service queues them (getRun.queued). */
    val queued = mutableStateListOf<Queued>()
    /** The open thread's ⋯ menu. */
    var threadMenu by mutableStateOf(false)
    /** The sign-in the browser was opened for, so a rotation or theme change doesn't open it again. */
    var browserOpenedFor: String? = null
    var error by mutableStateOf<String?>(null)
    var offline by mutableStateOf(false); private set
    var draft by mutableStateOf("")
    var refreshing by mutableStateOf(false); private set
    /** Threads' tab: 0 Active, 1 All, 2 Archived. */
    var threadsTab by mutableStateOf(0); private set
    var inboxDone by mutableStateOf(false); private set
    var search by mutableStateOf<String?>(null); private set
    /** What an action just did, in the service's words (a toast), and Undo when it can be taken back. */
    var notice by mutableStateOf<String?>(null)
    var undo by mutableStateOf<(() -> Unit)?>(null); private set

    fun dismissNotice() { notice = null; undo = null }
    /** The open thread's good mark, read when its menu opens. */
    var mark by mutableStateOf<Mark?>(null); private set
    /** 👍/👎's form in the service's words, for the open thread. */
    var feedbackWords by mutableStateOf<FeedbackWords?>(null); private set
    var hiddenLabel by mutableStateOf(""); private set
    /** Where Model and Permissions go back to: Settings, or the thread or page whose + opened them. */
    var agentBack by mutableStateOf(Screen.Settings); private set
    val pictures = mutableStateListOf<Attached>()
    val computers = mutableStateListOf<Computer>()
    var computer by mutableStateOf<String?>(null)
    var recording by mutableStateOf(false); private set
    var transcribing by mutableStateOf(false); private set
    var theme by mutableStateOf(store.theme); private set
    var notifyApprovals by mutableStateOf(store.notifyApprovals); private set
    var notifyReplies by mutableStateOf(store.notifyReplies); private set
    /** The current agent's memory files, model menu and permissions mode, once loaded. */
    var files by mutableStateOf<List<MemoryFile>?>(null); private set
    var filesSummary by mutableStateOf(""); private set
    var file by mutableStateOf<MemoryFile?>(null); private set
    var fileText by mutableStateOf<String?>(null); private set
    var picker by mutableStateOf<Picker?>(null); private set
    var mode by mutableStateOf<String?>(null); private set
    var modes by mutableStateOf<List<Mode>>(emptyList()); private set

    private var runJob: Job? = null
    private var watchJob: Job? = null
    private var searchJob: Job? = null
    private var signInJob: Job? = null
    private var recorder: MediaRecorder? = null
    private var recordFile: File? = null
    private var recordStart = 0L

    init {
        store.login()?.let { start(it) }
        // Allow or Deny on a notification: the Inbox and its badge follow at once.
        viewModelScope.launch {
            Events.answered.collect { uri ->
                approvals.removeAll { it.uri == uri }
                refreshInbox()
            }
        }
    }

    /** The app came back on screen: read the Inbox and the open thread again. */
    fun resumed() {
        if (!signedIn) return
        refreshInbox()
        if (screen == Screen.Chat && live == null) reloadTurns()
    }

    private suspend fun <R> io(block: () -> R): R = withContext(Dispatchers.IO) { block() }

    /** Run a call; a 401 signs out, no network shows as offline, anything else as the error line. */
    private fun call(block: suspend () -> Unit) = viewModelScope.launch {
        try {
            block()
            offline = false
        } catch (e: ApiError) {
            if (e.unauthorized) signOut() else error = e.message
        } catch (_: Offline) {
            offline = true
        } catch (e: Exception) {
            error = e.message
        }
    }

    private fun start(login: Login) {
        client = Client(login)
        signedIn = true
        Notifier.schedule(ctx)
        call {
            val s = io { client!!.session() }
            session = s
            val saved = store.agent
            selectAgent(if (saved != null && saved in s.agents) saved else s.agents.firstOrNull())
            pendingOpen?.let { (a, t) -> pendingOpen = null; openFrom(a, t) }
            watchInbox()
        }
    }

    /** Sign in at Languid, or at the owner's own service (Self-hosting?): an address like example.com or https://example.com. */
    fun beginSignIn(at: String = DEFAULT_SERVICE) {
        val service = at.trim().trimEnd('/').let { if (it.isEmpty()) DEFAULT_SERVICE else if ("://" in it) it else "https://$it" }
        signInJob?.cancel()
        signInJob = viewModelScope.launch {
            try {
                val started = io { Auth.start(service) }
                signIn = started
                while (isActive) {
                    delay(2000)
                    when (val p = io { Auth.poll(service, started) }) {
                        is LoginPoll.Done -> { store.save(p.login); signIn = null; start(p.login); return@launch }
                        is LoginPoll.Denied -> { signIn = null; error = p.message; return@launch }
                        LoginPoll.Expired -> { signIn = null; return@launch }
                        LoginPoll.Pending -> {}
                    }
                }
            } catch (e: Exception) {
                signIn = null
                error = e.message
            }
        }
    }

    fun cancelSignIn() {
        signInJob?.cancel()
        signIn = null
    }

    fun signOut() {
        Push.disable(ctx, client?.login)
        store.forget()
        Notifier.cancelAll(ctx)
        signInJob?.cancel()
        runJob?.cancel()
        client = null
        signedIn = false
        session = null
        agent = null
        home = null
        threads.clear(); approvals.clear(); answered.clear(); turns.clear(); pictures.clear(); computers.clear(); queued.clear()
        watchJob?.cancel()
        live = null
        screen = Screen.Threads
    }

    fun label(name: String): String = session?.labels?.get(name)?.takeIf { it.isNotBlank() } ?: name
    fun handle(name: String): String = session?.handles?.get(name).orEmpty()

    /** An agent's state as Home reads it: running, waiting, failed, done or idle. */
    fun stateOf(name: String): String = if (approvals.any { it.agent == name }) "waiting" else home?.states?.get(name).orEmpty()

    fun selectAgent(name: String?) {
        if (name == null || name == agent) return
        agent = name
        store.agent = name
        thread = null
        turns.clear()
        computer = null
        files = null; picker = null; mode = null
        loadThreads()
        loadHome()
    }

    fun loadThreads(): Job? {
        val a = agent ?: return null
        val q = search?.trim().orEmpty()
        val archived = threadsTab == 2 && q.isEmpty()
        return call {
            val list = io { client!!.threads(a, TimeZone.getDefault().id, q, archived) }
            // Only if nothing changed meanwhile: another tab or search asked since.
            if (agent == a && q == search?.trim().orEmpty() && archived == (threadsTab == 2 && q.isEmpty())) {
                threads.clear(); threads.addAll(list.threads); threadsEmpty = list.empty
            }
        }
    }

    fun pickTab(i: Int) {
        val wasArchived = threadsTab == 2
        threadsTab = i
        if (wasArchived != (i == 2)) loadThreads()
    }

    /** Search threads on the service (names and messages), a moment after typing stops; null closes the search. */
    fun searchFor(q: String?) {
        val was = search?.trim().orEmpty()
        search = q
        searchJob?.cancel()
        if (q?.trim().orEmpty() == was) return
        searchJob = viewModelScope.launch {
            delay(300)
            loadThreads()
        }
    }

    fun loadHome(): Job? {
        val a = agent ?: return null
        return call {
            val h = io { client!!.home(a, TimeZone.getDefault().id) }
            if (agent == a) home = h
        }
    }

    fun refreshInbox(): Job? {
        val c = client ?: return null
        val agents = session?.agents ?: return null
        return call {
            val all = io { agents.flatMap { c.approvals(it) } }
            approvals.clear(); approvals.addAll(all)
            if (store.notifyApprovals) Notifier.approvals(ctx, all, ::label)
        }
    }

    /** Pulled down on Home, Inbox or Threads: read threads, Home and every agent's approvals again. */
    fun refresh() {
        if (refreshing) return
        refreshing = true
        viewModelScope.launch {
            if (inboxDone) loadAnswered()
            listOfNotNull(loadThreads(), loadHome(), refreshInbox()).joinAll()
            refreshing = false
        }
    }

    private fun watchInbox() = viewModelScope.launch {
        var n = 0
        while (isActive && signedIn) {
            refreshInbox()
            // Thread and agent states change with runs elsewhere: read them now and then.
            if (n++ % 3 == 0 && screen != Screen.Chat) { loadThreads(); loadHome() }
            delay(20_000)
        }
    }

    fun answer(a: Approval, approved: Boolean, always: Boolean = false) {
        approvals.remove(a)
        Notifier.answered(ctx, a)
        call {
            io { client!!.answer(a, approved, always) }
            refreshInbox()
            if (inboxDone) loadAnswered()
        }
    }

    /** The Done tab: what was answered lately, on any agent, newest first. */
    fun loadAnswered() {
        val c = client ?: return
        val agents = session?.agents ?: return
        call {
            val all = io { agents.flatMap { c.answered(it) } }.sortedByDescending { it.at }.take(50)
            answered.clear(); answered.addAll(all)
        }
    }

    fun pickInboxTab(done: Boolean) {
        inboxDone = done
        if (done) loadAnswered()
    }

    fun go(s: Screen) {
        attachSheet = false
        threadMenu = false
        // Leaving a search lists the tab's threads again.
        if (search != null) { search = null; searchJob?.cancel(); if (s != Screen.Threads) loadThreads() }
        when (s) {
            Screen.Inbox -> refreshInbox()
            Screen.Threads -> { loadThreads(); loadHome() }
            Screen.New -> { runJob?.cancel(); thread = null; threadName = ""; turns.clear(); queued.clear(); live = null; loadHome() }
            Screen.Settings -> loadAgentSettings()
            Screen.Memory -> loadFiles()
            else -> {}
        }
        screen = s
    }

    /** Model or Permissions from the message box's +: back returns to the page it was opened on. */
    fun openAgentPage(s: Screen) {
        agentBack = screen
        attachSheet = false
        loadAgentSettings()
        screen = s
    }

    /** Back from Model or Permissions. */
    fun leaveAgentPage() {
        val to = agentBack
        agentBack = Screen.Settings
        if (to == Screen.Settings) go(Screen.Settings) else screen = to
    }

    // ---------- Thread menu ----------

    fun openThreadMenu() {
        threadMenu = true
        mark = null
        val a = agent ?: return
        val t = thread ?: return
        call { val mk = io { client!!.mark(a, t) }; if (thread == t) mark = mk }
    }

    /** Mark as good through the latest reply, or take the mark off. */
    fun toggleMark() {
        val a = agent ?: return
        val t = thread ?: return
        val now = mark ?: return
        threadMenu = false
        call {
            val next = io { if (now.marked) client!!.mark(a, t, good = false, through = now.through) else client!!.mark(a, t, good = true, message = now.message) }
            if (thread == t) mark = next
        }
    }

    fun archive() {
        val a = agent ?: return
        val t = thread ?: return
        threadMenu = false
        // As the chat: the page stays on the thread, with Undo beside what happened.
        call {
            val done = io { client!!.archive(a, t, true) }
            undo = { undo = null; notice = null; call { io { client!!.archive(a, t, false) }; loadThreads() } }
            notice = done.ifBlank { null }
            loadThreads()
        }
    }

    /** 👍 or 👎 on a reply with a note; the service's words once it's saved. */
    fun sendFeedback(message: String, good: Boolean, note: String) {
        val a = agent ?: return
        val t = thread ?: return
        call { val saved = io { client!!.feedback(a, t, message, good, note.trim()) }; undo = null; notice = saved }
    }

    /** The current agent's model and permissions mode, for Settings. */
    fun loadAgentSettings() {
        val a = agent ?: return
        call { val p = io { client!!.picker(a) }; if (agent == a) picker = p }
        call { val (md, all) = io { client!!.approvalMode(a) }; if (agent == a) { mode = md; modes = all } }
    }

    fun loadFiles() {
        val a = agent ?: return
        call { val (f, summary) = io { client!!.files(a) }; if (agent == a) { files = f; filesSummary = summary } }
    }

    fun openFile(f: MemoryFile) {
        val a = agent ?: return
        file = f
        fileText = null
        screen = Screen.MemoryFile
        call { val t = io { client!!.readFile(a, f.path) }; if (file == f) fileText = t }
    }

    /** Save a permissions mode on the agent, as the web chat's Permissions menu does. */
    fun pickMode(value: String) {
        val a = agent ?: return
        val was = mode
        mode = value
        call {
            try { io { client!!.setApprovalMode(a, value) } } catch (e: Exception) { mode = was; throw e }
        }
    }

    /** Put the agent on a model, or change only the current model's reasoning; the menu is read again after. */
    fun pickModel(model: PickerModel?, reasoning: String? = null) {
        val a = agent ?: return
        picker?.let { p -> picker = p.copy(current = model?.copy(reasoning = reasoning ?: p.current.reasoning) ?: p.current.copy(reasoning = reasoning)) }
        call {
            io { client!!.setModel(a, model, reasoning) }
            val p = io { client!!.picker(a) }
            if (agent == a) picker = p
        }
    }

    /** Shared from another app: a new thread for the selected agent, the text waiting in the composer. */
    fun share(text: String) {
        go(Screen.New)
        draft = text
    }

    fun openThread(t: ThreadInfo) {
        val a = agent ?: return
        attachSheet = false
        if (screen != Screen.Chat && screen != Screen.Settings) back = screen
        thread = t.rkey
        threadName = t.name
        turns.clear()
        queued.clear()
        hidden = 0
        activity = null
        runJob?.cancel()
        live = null
        screen = Screen.Chat
        call { loadItems(a, t.rkey) }
        watchThread()
    }

    /**
     * Read the open thread from the service. A run going in it (from another device, a routine, a task coming back)
     * is followed from its start. True when something changed.
     */
    private suspend fun loadItems(a: String, t: String): Boolean {
        val got = io { client!!.items(a, t) }
        if (agent != a || thread != t) return false
        val changed = got.turns != turns.toList() || got.hidden != hidden || got.activity != activity
        if (changed) { turns.clear(); turns.addAll(got.turns); hidden = got.hidden }
        activity = got.activity
        placeholder = got.placeholder
        feedbackWords = got.feedback
        hiddenLabel = got.hiddenLabel
        val run = got.run
        if (run != null && live?.run != run) {
            runJob?.cancel()
            runJob = viewModelScope.launch { follow(Started(run, t, 0), notify = false) }
        }
        // A reply being graded: keep asking often until its grade is in.
        return changed || run != null || got.gradesPending
    }

    /**
     * While a thread is open and nothing is being followed: read it again every few seconds after a change,
     * then every 10 seconds, so a message from another device or a routine's run shows up without a pull.
     */
    private fun watchThread() {
        watchJob?.cancel()
        watchJob = viewModelScope.launch {
            var quiet = 0
            while (isActive) {
                delay(if (quiet < 10) 3_000 else 10_000)
                val a = agent ?: continue
                val t = thread ?: continue
                if (screen != Screen.Chat || !Visible.on || live != null) continue
                quiet = try {
                    if (loadItems(a, t)) 0 else quiet + 1
                } catch (e: ApiError) {
                    if (e.unauthorized) { signOut(); return@launch }
                    quiet + 1
                } catch (_: IOException) {
                    quiet + 1
                }
            }
        }
    }

    fun openIdea(i: Idea) {
        val t = i.thread
        if (t != null) openThread(threads.firstOrNull { it.rkey == t } ?: ThreadInfo(t, i.text, "")) else draft = i.text
    }

    /** Read the open thread again from the service, keeping what's on screen until it comes. */
    private fun reloadTurns() {
        val a = agent ?: return
        val t = thread ?: return
        call { loadItems(a, t) }
    }

    /** From a notification: the agent's thread, or the Inbox when there's no thread. */
    fun openFrom(agentName: String, threadKey: String?) {
        val s = session
        if (s == null) { pendingOpen = agentName to threadKey; return }
        if (agentName !in s.agents) return
        selectAgent(agentName)
        if (threadKey == null) go(Screen.Inbox) else openThread(threads.firstOrNull { it.rkey == threadKey } ?: ThreadInfo(threadKey, "", ""))
    }

    fun openApprovalThread(ap: Approval) {
        if (ap.agent != agent) selectAgent(ap.agent)
        val t = ap.thread ?: return
        openThread(threads.firstOrNull { it.rkey == t } ?: ThreadInfo(t, "", ""))
    }

    fun rename(title: String) {
        val a = agent ?: return
        val t = thread ?: return
        val clean = title.trim()
        if (clean.isEmpty()) return
        threadName = clean
        call {
            io { client!!.rename(a, t, clean) }
            loadThreads()
        }
    }

    fun send() {
        val a = agent ?: return
        val text = draft.trim()
        if (text.isEmpty() && pictures.isEmpty()) return
        val images = pictures.map { it.picture }
        val on = computer
        draft = ""
        pictures.clear()
        attachSheet = false
        // A run going in this thread: the message joins it (the service queues it), and this screen keeps following that run.
        val going = live
        if (going != null && screen == Screen.Chat) {
            // Shown as queued at once; the next getRun says what the service queued.
            queued.add(Queued("", text))
            call { io { client!!.send(a, going.thread, text, images, on) } }
            return
        }
        if (screen != Screen.Chat) {
            back = if (screen == Screen.New) Screen.Threads else screen
            thread = null; threadName = text.lineSequence().first().take(80); turns.clear(); queued.clear(); hidden = 0; live = null
            screen = Screen.Chat
            watchThread()
        }
        turns.add(Turn.User(text))
        runJob = viewModelScope.launch {
            try {
                val started = io { client!!.send(a, thread, text, images, on) }
                thread = started.thread
                follow(started, notify = true)
            } catch (e: ApiError) {
                if (e.unauthorized) signOut() else error = e.message
            } catch (_: Offline) {
                offline = true
            }
        }
    }

    /** When follow last read the thread, so a busy run doesn't ask for it on every poll. */
    private var lastRead = 0L

    /** A message sent during the run that the thread already shows as yours (the run took it). */
    private fun shownAsSent(text: String) = turns.takeLast(4).any { it is Turn.User && it.text == text }

    private suspend fun follow(started: Started, notify: Boolean) {
        live = Live(started.run, started.thread)
        var since = started.since
        // A deploy restarts Languid: it answers 5xx for a few seconds, then picks the run up again under the same id
        // (so it is unknown for a moment). Keep asking for about two minutes before calling the run lost.
        var lostSince = 0L
        while (true) {
            val status = try {
                io { client!!.run(started.run, since) }.also { offline = false; lostSince = 0L }
            } catch (_: Offline) {
                // The run goes on at Languid; keep asking.
                offline = true; delay(1500); continue
            } catch (e: ApiError) {
                if (e.status < 500 && e.code != "RunNotFound") { live = null; throw e }
                if (lostSince == 0L) lostSince = System.currentTimeMillis()
                if (System.currentTimeMillis() - lostSince > 120_000) {
                    live = null
                    reloadTurns()
                    throw e
                }
                delay(2000); continue
            }
            since = status.next
            val l = live ?: return
            if (l.run != started.run) return
            live = l.copy(partial = status.partial.orEmpty())
            if (status.status == "running" && thread == started.thread) {
                // The service's queue, plus anything sent since that it hasn't seen yet.
                val mine = queued.filter { it.id.isEmpty() && status.queued.none { q -> q.text == it.text } && !shownAsSent(it.text) }
                val next = status.queued + mine
                if (next != queued.toList()) { queued.clear(); queued.addAll(next) }
            }
            if (status.events.any { it.type == "approval" || it.type == "decision" }) refreshInbox()
            // Steps and words are drawn from getItems: read it again when the run moved, at most once a second.
            val now = System.currentTimeMillis()
            if (status.events.isNotEmpty() && now - lastRead > 1000) { lastRead = now; reloadTurns() }
            if (status.status != "running") {
                live = null
                queued.clear()
                reloadTurns()
                // Queued messages the run ended without taking go back in the message box, to send or change.
                if (status.unsent.isNotEmpty() && thread == started.thread) draft = (status.unsent + draft.trim()).filter(String::isNotBlank).joinToString("\n\n")
                // A failed turn says why in the thread itself (getItems' error); a run elsewhere says it here.
                if (status.status == "error" && !status.stopped && status.error != "stopped" && thread != started.thread) status.error?.let { error = it }
                if (notify && !Visible.on && store.notifyReplies) notifyFinished(started, status)
                loadThreads()
                loadHome()
                return
            }
            delay(400)
        }
    }

    /** The reply as the service wrote it, or its error, for a notification while the app is away. */
    private suspend fun notifyFinished(started: Started, status: RunStatus) {
        val a = agent ?: return
        if (status.stopped || status.error == "stopped") return
        val text = if (status.status == "error") status.error.orEmpty() else try {
            (io { client!!.items(a, started.thread) }.turns.lastOrNull() as? Turn.Agent)?.text.orEmpty()
        } catch (_: IOException) {
            ""
        }
        Notifier.finished(ctx, started.run, label(a), text, a, started.thread)
    }

    fun stop() {
        val r = live?.run ?: return
        call { io { client!!.stop(r) } }
    }

    // ---------- Attach ----------

    fun openAttach() {
        attachSheet = true
        loadAgentSettings()
        call {
            val list = io { client!!.computers() }
            computers.clear(); computers.addAll(list)
        }
    }

    /** A photo or picture for the next message: at most 4, scaled to 1600 px and sent as JPEG. */
    fun addPicture(uri: Uri) {
        if (pictures.size >= 4) return
        call {
            val attached = io { load(uri) } ?: return@call
            if (pictures.size < 4) pictures.add(attached)
        }
    }

    fun removePicture(a: Attached) {
        pictures.remove(a)
    }

    private fun load(uri: Uri): Attached? {
        val bmp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri)) { d, info, _ ->
                val s = info.size
                val k = 1600f / maxOf(s.width, s.height)
                if (k < 1f) d.setTargetSize((s.width * k).toInt(), (s.height * k).toInt())
                d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } else {
            ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }?.let { b ->
                val k = 1600f / maxOf(b.width, b.height)
                if (k < 1f) Bitmap.createScaledBitmap(b, (b.width * k).toInt(), (b.height * k).toInt(), true) else b
            }
        } ?: return null
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 85, out)
        val k = 160f / maxOf(bmp.width, bmp.height)
        val thumb = Bitmap.createScaledBitmap(bmp, maxOf(1, (bmp.width * k).toInt()), maxOf(1, (bmp.height * k).toInt()), true)
        return Attached(Picture(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP), "image/jpeg"), thumb.asImageBitmap())
    }

    /** Where the camera writes a photo before it's attached. */
    fun cameraFile(): File = File(ctx.cacheDir, "camera").apply { mkdirs() }.let { File(it, "photo.jpg") }

    // ---------- Voice ----------

    fun startRecording() {
        if (recording || transcribing) return
        val f = File(ctx.cacheDir, "voice.m4a")
        try {
            @Suppress("DEPRECATION")
            val r = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(ctx) else MediaRecorder()
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioSamplingRate(44_100)
            r.setAudioEncodingBitRate(64_000)
            r.setOutputFile(f.absolutePath)
            r.prepare()
            r.start()
            recorder = r
            recordFile = f
            recordStart = System.currentTimeMillis()
            recording = true
        } catch (e: Exception) {
            error = e.message
        }
    }

    /** Stop recording and put what the service heard into the message box. */
    fun stopRecording() {
        val r = recorder ?: return
        val f = recordFile ?: return
        recorder = null
        recording = false
        val seconds = (System.currentTimeMillis() - recordStart) / 1000.0
        try {
            r.stop()
        } catch (_: RuntimeException) {
            // Stopped before any audio arrived: nothing to send.
            r.release(); f.delete(); return
        }
        r.release()
        val a = agent ?: return
        transcribing = true
        call {
            try {
                val audio = io { Base64.encodeToString(f.readBytes(), Base64.NO_WRAP) }
                val text = io { client!!.transcribe(a, audio, "audio/mp4", seconds) }.trim()
                if (text.isNotEmpty()) draft = if (draft.isBlank()) text else "${draft.trimEnd()} $text"
            } finally {
                transcribing = false
                f.delete()
            }
        }
    }

    // ---------- Settings ----------

    fun pickTheme(t: String) { theme = t; store.theme = t }
    fun pickNotifyApprovals(on: Boolean) { notifyApprovals = on; store.notifyApprovals = on }
    fun pickNotifyReplies(on: Boolean) { notifyReplies = on; store.notifyReplies = on }

    /** A page of Languid on the web, for what the app doesn't do itself. */
    fun web(path: String): String = (client?.login?.url ?: DEFAULT_SERVICE) + path

    override fun onCleared() {
        recorder?.release()
        super.onCleared()
    }
}
