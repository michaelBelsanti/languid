package ai.languid.android

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class Screen { Home, Inbox, Threads, Chat }

/** A run being written: its reply so far, steps taken, and what it waits on. */
data class Live(val run: String, val partial: String = "", val steps: Int = 0, val waiting: String? = null)

class AppModel(app: Application) : AndroidViewModel(app) {
    private val store = Store(app)
    private val ctx get() = getApplication<Application>()
    /** Where a tapped notification asked to go, until the session has loaded. */
    private var pendingOpen: Pair<String, String?>? = null
    private var client: Client? = null

    var signIn by mutableStateOf<LoginStart?>(null); private set
    var signedIn by mutableStateOf(false); private set
    var session by mutableStateOf<Session?>(null); private set
    var agent by mutableStateOf<String?>(null); private set
    var screen by mutableStateOf(Screen.Home)
    var switcher by mutableStateOf(false)
    val threads = mutableStateListOf<ThreadInfo>()
    val approvals = mutableStateListOf<Approval>()
    var thread by mutableStateOf<String?>(null); private set
    var threadName by mutableStateOf(""); private set
    val turns = mutableStateListOf<Turn>()
    var live by mutableStateOf<Live?>(null); private set
    var error by mutableStateOf<String?>(null)
    var offline by mutableStateOf(false); private set
    var draft by mutableStateOf("")
    var refreshing by mutableStateOf(false); private set

    private var runJob: Job? = null
    private var signInJob: Job? = null

    init {
        store.login()?.let { start(it) }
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

    fun beginSignIn() {
        signInJob?.cancel()
        signInJob = viewModelScope.launch {
            try {
                val started = io { Auth.start(DEFAULT_SERVICE) }
                signIn = started
                while (isActive) {
                    delay(2000)
                    when (val p = io { Auth.poll(DEFAULT_SERVICE, started) }) {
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

    fun signOut() {
        store.forget()
        Notifier.cancelAll(ctx)
        client = null
        signedIn = false
        session = null
        agent = null
        threads.clear(); approvals.clear(); turns.clear()
        live = null
    }

    fun label(name: String): String = session?.labels?.get(name)?.takeIf { it.isNotBlank() } ?: name
    fun handle(name: String): String = session?.handles?.get(name).orEmpty()

    fun selectAgent(name: String?) {
        switcher = false
        if (name == null || name == agent) return
        agent = name
        store.agent = name
        thread = null
        turns.clear()
        loadThreads()
    }

    fun loadThreads(): Job? {
        val a = agent ?: return null
        return call {
            val list = io { client!!.threads(a) }
            threads.clear(); threads.addAll(list)
        }
    }

    fun refreshInbox(): Job? {
        val c = client ?: return null
        val agents = session?.agents ?: return null
        return call {
            val all = io { agents.flatMap { c.approvals(it) } }
            approvals.clear(); approvals.addAll(all)
            Notifier.approvals(ctx, all, ::label)
        }
    }

    /** Pulled down on Home, Inbox or Threads: read threads and every agent's approvals again. */
    fun refresh() {
        if (refreshing) return
        refreshing = true
        viewModelScope.launch {
            listOfNotNull(loadThreads(), refreshInbox()).joinAll()
            refreshing = false
        }
    }

    private fun watchInbox() = viewModelScope.launch {
        while (isActive && signedIn) {
            refreshInbox()
            delay(20_000)
        }
    }

    fun answer(a: Approval, approved: Boolean, always: Boolean = false) {
        approvals.remove(a)
        Notifier.answered(ctx, a)
        call {
            io { client!!.answer(a, approved, always) }
            refreshInbox()
        }
    }

    fun newThread() {
        thread = null
        threadName = ""
        turns.clear()
        live = null
        screen = Screen.Chat
    }

    /** Shared from another app: a new thread for the selected agent, the text waiting in the composer. */
    fun share(text: String) {
        switcher = false
        newThread()
        draft = text
    }

    fun openThread(t: ThreadInfo) {
        val a = agent ?: return
        thread = t.rkey
        threadName = t.name
        turns.clear()
        live = null
        screen = Screen.Chat
        call {
            val list = io { client!!.turns(a, t.rkey) }
            if (thread == t.rkey) { turns.clear(); turns.addAll(list) }
        }
    }

    /** Read the open thread again from the service, keeping what's on screen until it comes. */
    private fun reloadTurns() {
        val a = agent ?: return
        val t = thread ?: return
        call {
            val list = io { client!!.turns(a, t) }
            if (agent == a && thread == t) { turns.clear(); turns.addAll(list) }
        }
    }

    /** From a notification: the agent's thread, or the Inbox when there's no thread. */
    fun openFrom(agentName: String, threadKey: String?) {
        val s = session
        if (s == null) { pendingOpen = agentName to threadKey; return }
        if (agentName !in s.agents) return
        switcher = false
        selectAgent(agentName)
        if (threadKey == null) screen = Screen.Inbox
        else openThread(threads.firstOrNull { it.rkey == threadKey } ?: ThreadInfo(threadKey, "", ""))
    }

    fun openApprovalThread(ap: Approval) {
        if (ap.agent != agent) selectAgent(ap.agent)
        val t = ap.thread ?: return
        openThread(threads.firstOrNull { it.rkey == t } ?: ThreadInfo(t, "", ""))
    }

    fun send() {
        val a = agent ?: return
        val text = draft.trim()
        if (text.isEmpty() || live != null) return
        draft = ""
        if (screen != Screen.Chat) newThread()
        turns.add(Turn.User(text))
        runJob = viewModelScope.launch {
            try {
                val started = io { client!!.send(a, thread, text) }
                thread = started.thread
                follow(started)
            } catch (e: ApiError) {
                if (e.unauthorized) signOut() else error = e.message
            } catch (_: Offline) {
                offline = true
            }
        }
    }

    private suspend fun follow(started: Started) {
        live = Live(started.run)
        var since = started.since
        while (true) {
            val status = try {
                io { client!!.run(started.run, since) }.also { offline = false }
            } catch (_: Offline) {
                // The run goes on at Languid; keep asking.
                offline = true; delay(1500); continue
            }
            since = status.next
            var l = live ?: return
            var refresh = false
            // Something new said: read the thread again as the service lays it out.
            val said = status.events.any { it.type == "text" }
            for (ev in status.events) when (ev.type) {
                "text" -> l = l.copy(steps = 0, partial = "")
                "tool_call" -> l = l.copy(steps = l.steps + 1)
                "approval" -> { l = l.copy(waiting = ev.tool ?: "an action"); refresh = true }
                "tool_result" -> l = l.copy(waiting = null)
            }
            live = l.copy(partial = status.partial.orEmpty())
            if (refresh) refreshInbox()
            if (said || status.status != "running") reloadTurns()
            if (status.status != "running") {
                live = null
                if (!Visible.on) notifyFinished(started, status)
                if (status.status == "error" && !status.stopped && status.error != "stopped") error = status.error ?: "The run failed."
                loadThreads()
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
            (io { client!!.turns(a, started.thread) }.lastOrNull() as? Turn.Agent)?.text.orEmpty()
        } catch (_: java.io.IOException) {
            ""
        }
        Notifier.finished(ctx, started.run, label(a), text, a, started.thread)
    }

    fun stop() {
        val r = live?.run ?: return
        call { io { client!!.stop(r) } }
    }
}
