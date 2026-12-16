package ai.languid.android

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID

/**
 * Languid's XRPC API (docs/site/developer-api.md) and the CLI's browser sign-in
 * (/oauth/login/start and /oauth/login/poll). The same calls as the desktop app (desktop/src/api.rs).
 * Thin client: every policy (permissions, wording, which model) is the service's. Blocking; call off the main thread.
 */
const val DEFAULT_SERVICE = "https://languid.ai"

class ApiError(val status: Int, val code: String, message: String) : IOException(message) {
    val unauthorized get() = status == 401
}

/** Languid didn't answer (no network, or a deploy is restarting it). */
class Offline(cause: Throwable) : IOException("Languid isn't reachable", cause)

data class Login(val url: String, val token: String, val handle: String)

data class LoginStart(val login: String, val secret: String, val code: String, val url: String)

sealed interface LoginPoll {
    data object Pending : LoginPoll
    data object Expired : LoginPoll
    data class Denied(val message: String) : LoginPoll
    data class Done(val login: Login) : LoginPoll
}

data class Session(
    val handle: String,
    val agents: List<String>,
    val handles: Map<String, String>,
    val labels: Map<String, String>,
    /** The spend against the owner's limit in the service's words, when there is one. */
    val credit: String? = null,
    /** The service's VAPID public key, when it sends push (UnifiedPush registers with it). */
    val vapidPublicKey: String? = null,
)

/** Something the service told this phone (notify.listPending): a chat finished (`reply`), a call waits (`approval`), or what an agent sent. */
data class Notice(val id: String, val agent: String, val title: String, val text: String, val at: Long, val thread: String?, val kind: String?)

/**
 * A thread in a list. `state`: running, waiting or failed, as the service draws it (null when idle), and `stateLabel`
 * the same in words; `active`: listed under Active; `preview`: its first message.
 */
data class ThreadInfo(
    val rkey: String,
    val name: String,
    val updatedAt: String,
    val state: String? = null,
    val preview: String = "",
    val stateLabel: String? = null,
    val active: Boolean = false,
    /** Which date group it goes under in the phone's time zone (Today, Yesterday, This week, Earlier). */
    val group: String = "",
    /** Around the first match, when the list is a search's. */
    val excerpt: String = "",
)

/** A thread's good mark: whether it's marked, the reply to mark through, the mark to clear, and the menu's words. */
data class Mark(val marked: Boolean, val message: String?, val through: String?, val label: String)

/** 👍/👎's form in the service's words. */
data class FeedbackWords(val good: String, val bad: String, val send: String)

/** The threads, and what to show when there are none. */
data class ThreadList(val threads: List<ThreadInfo>, val empty: String)

/** One of Home's ideas: words for the message box, or a thread to pick up. */
data class Idea(val text: String, val sub: String, val thread: String?)

/** Home as the service lays it out (ai.languid.home.get): the greeting, ideas, each agent's state, and the message box's placeholder. */
data class Home(val greeting: String, val ideas: List<Idea>, val states: Map<String, String>, val placeholder: String = "")

data class Computer(val name: String, val online: Boolean)

/** A picture to send with a message, base64. */
data class Picture(val data: String, val mimeType: String)

/** One entry in a thread as the service lays it out (ai.languid.thread.getItems). */
sealed interface Turn {
    /** A message of yours; `from` is someone else's handle when they wrote it. */
    data class User(val text: String, val from: String? = null, /** How many pictures came with it. */ val images: Int = 0) : Turn
    /** A routine's run starting: its name and goal. */
    data class Routine(val name: String, val goal: String) : Turn
    /** A task's result coming back. */
    data class Task(val title: String, val outcome: String, val reply: String) : Turn
    /**
     * What the agent said, the steps the service counted before it and each as the service words it, and why it
     * stopped if it failed. `errorTone` "action" when the owner has something to fix, else quiet.
     */
    data class Agent(
        val text: String, val steps: Int, val calls: List<Call> = emptyList(), val error: String? = null, val errorTone: String? = null,
        /** The fold line as the service words it: the step running now or the latest, and "3 steps · 1 failed". */
        val stepsTitle: String = "", val stepsLabel: String = "",
        /** Its grade against the agent's evals, as the web's margin draws it. */
        val grade: Grade? = null,
        /** Its message key, for 👍/👎 and Correct. */
        val message: String? = null,
    ) : Turn
}

/**
 * A reply's grade in the service's words: the tag (`label`: "67%", "Not graded", or "Evals" while `pending`), whether
 * every grader passed, the list's head ("2 of 3 passed"), each grader's line, and the ones that didn't apply.
 */
data class Grade(
    val pending: Boolean, val label: String, val passed: Boolean?, val head: String,
    val rows: List<GradeRow>, val naLabel: String, val naTitles: List<String>,
)

/** One line of a grade: a grader and whether it passed, or (`group`) an old eval's name over its items. */
data class GradeRow(val text: String, val passed: Boolean, val group: Boolean, val item: Boolean)

/** A step in a finished turn as the service words it: what it did, the call itself, the tool and computer, done, failed or running, and its output cut short. */
data class Call(val what: String, val call: String, val where: String, val status: String, val output: String?)

data class Approval(
    val agent: String,
    val uri: String,
    val thread: String?,
    /** The card in the service's words: "Scout would like to reply on Bluesky". */
    val question: String,
    /** Where and with what: "bash on clipper". */
    val sub: String,
    /** The call's arguments, one per line. */
    val details: String,
    /** The Always allow button's label, when the request offers a rule to save. */
    val alwaysLabel: String?,
    /** "Allowed 4 times" when the owner keeps saying yes: Always allow comes first, with this tag. */
    val allowedTag: String? = null,
    /** A page to open before answering, such as a site draft's Preview: its label and HTTPS address. */
    val link: Pair<String, String>? = null,
    /** When it was asked. */
    val createdAt: String = "",
)

/** A request the owner answered (approval.listAnswered), in the service's words: the question, where, and the answer. */
data class Done(val agent: String, val uri: String, val thread: String?, val question: String, val sub: String, val answer: String, val at: String)

/** A memory file as ai.languid.file.list gives it: its path, its name as shown, what it's for, how long, and whether it's pinned or read-only. */
data class MemoryFile(val path: String, val name: String, val description: String, val chars: Int, val pinned: Boolean, val readOnly: Boolean)

/** A permissions mode as the service words it: ask, auto or allow, its name and a note. */
data class Mode(val value: String, val label: String, val note: String)

/** A model in the service's menu, with the reasoning levels it takes (and, for the current one, the level it's on). */
data class PickerModel(val provider: String, val id: String, val name: String, val levels: List<String>, val reasoning: String? = null)

/** The model menu as the service groups it (ai.languid.model.picker): Favorites, Languid, Recent, All models. */
data class Picker(val current: PickerModel, val groups: List<Pair<String, List<PickerModel>>>)

data class Started(val run: String, val thread: String, val since: Long)

/** One event of a run; `arguments` is the call's JSON, as given. */
data class RunEvent(val type: String, val text: String?, val tool: String?, val id: String? = null, val arguments: String? = null) {
    /** The intention the agent stated for a call (call_intention), in its own words; null when it gave none. */
    val intention: String?
        get() = try {
            arguments?.let { JSONObject(it).optString("call_intention").trim().takeIf(String::isNotEmpty) }
        } catch (_: Exception) {
            null
        }
}

/** A message waiting for the run's next turn (getRun.queued): the service's id and its text. */
data class Queued(val id: String, val text: String)

data class RunStatus(
    val status: String,
    val events: List<RunEvent>,
    val next: Long,
    val partial: String?,
    val error: String?,
    val stopped: Boolean,
    /** Messages sent while the run goes, waiting for its next turn. */
    val queued: List<Queued> = emptyList(),
    /** Queued messages the run ended without taking: they go back in the message box. */
    val unsent: List<String> = emptyList(),
)

/**
 * A thread as getItems lays it out: its entries, the run answering in it now and what the thread says about it
 * (Working, Waiting for approval), how many older entries were left out, and the message box's placeholder.
 */
data class Items(
    val turns: List<Turn>, val run: String?, val hidden: Int, val activity: String? = null, val placeholder: String = "", val gradesPending: Boolean = false,
    val feedback: FeedbackWords? = null, val hiddenLabel: String = "",
)

private fun JSONObject.str(key: String): String = if (isNull(key)) "" else optString(key, "")
private fun JSONObject.strOrNull(key: String): String? = if (has(key) && !isNull(key)) optString(key) else null
private fun JSONObject.strMap(key: String): Map<String, String> {
    val o = optJSONObject(key) ?: return emptyMap()
    return o.keys().asSequence().associateWith { o.optString(it) }
}

private fun request(method: String, url: String, token: String?, body: JSONObject?): JSONObject {
    val conn = try {
        (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 30_000
            setRequestProperty("User-Agent", "languid-android/${BuildInfo.VERSION}")
            setRequestProperty("Accept", "application/json")
            if (token != null) setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                outputStream.use { it.write(body.toString().toByteArray()) }
            }
        }
    } catch (e: IOException) {
        throw Offline(e)
    }
    try {
        val code = try { conn.responseCode } catch (e: IOException) { throw Offline(e) }
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
        val json = try { if (text.isBlank()) JSONObject() else JSONObject(text) } catch (_: Exception) { JSONObject() }
        if (code !in 200..299) throw ApiError(code, json.str("error"), json.str("message").ifEmpty { "Languid answered $code" })
        return json
    } finally {
        conn.disconnect()
    }
}

private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

object Auth {
    fun start(service: String): LoginStart {
        val v = request("POST", "$service/oauth/login/start", null, JSONObject())
        val started = LoginStart(v.str("login"), v.str("secret"), v.str("code"), v.str("url"))
        // Only open a sign-in page on the service itself.
        require(started.url.startsWith("$service/")) { "the sign-in link isn't on $service" }
        return started
    }

    fun poll(service: String, started: LoginStart): LoginPoll {
        val v = try {
            request("POST", "$service/oauth/login/poll", null, JSONObject().put("login", started.login).put("secret", started.secret))
        } catch (e: ApiError) {
            return when {
                e.status == 404 || e.status == 410 -> LoginPoll.Expired
                e.status >= 500 || e.status == 429 -> LoginPoll.Pending
                else -> throw e
            }
        } catch (_: Offline) {
            return LoginPoll.Pending
        }
        return when (v.str("status")) {
            "done" -> LoginPoll.Done(Login(service, v.str("token"), v.str("handle")))
            "denied" -> LoginPoll.Denied(v.str("message").ifEmpty { "The sign-in was denied." })
            else -> LoginPoll.Pending
        }
    }
}

class Client(val login: Login) {
    private fun get(method: String, vararg query: Pair<String, String>): JSONObject {
        val q = query.joinToString("&") { "${enc(it.first)}=${enc(it.second)}" }
        return request("GET", "${login.url}/xrpc/$method" + (if (q.isEmpty()) "" else "?$q"), login.token, null)
    }

    private fun post(method: String, body: JSONObject): JSONObject = request("POST", "${login.url}/xrpc/$method", login.token, body)

    fun session(): Session {
        val v = get("ai.languid.session.get")
        val agents = v.optJSONArray("agents")?.let { a -> List(a.length()) { a.getString(it) } } ?: emptyList()
        return Session(
            v.str("handle"), agents, v.strMap("agentHandles"), v.strMap("agentLabels"),
            credit = v.strOrNull("credit"),
            vapidPublicKey = v.strOrNull("vapidPublicKey"),
        )
    }

    /** What the service told this phone's owner since `since` (ms), newest last. */
    fun pending(since: Long): List<Notice> {
        val a = get("ai.languid.notify.listPending", "since" to since.toString()).optJSONArray("notices") ?: JSONArray()
        return List(a.length()) { a.getJSONObject(it) }.map { Notice(it.str("id"), it.str("agent"), it.str("title"), it.str("text"), it.optLong("at"), it.strOrNull("thread"), it.strOrNull("kind")) }
    }

    /** This phone's UnifiedPush endpoint and its Web Push keys, for the service to push to. */
    fun registerDevice(endpoint: String, p256dh: String, auth: String, label: String) {
        post("ai.languid.notify.registerDevice", JSONObject().put("endpoint", endpoint).put("keys", JSONObject().put("p256dh", p256dh).put("auth", auth)).put("label", label))
    }

    fun unregisterDevice(endpoint: String) {
        post("ai.languid.notify.unregisterDevice", JSONObject().put("endpoint", endpoint))
    }

    /** Home for this agent in the phone's time zone. */
    fun home(agent: String, zone: String): Home {
        val v = get("ai.languid.home.get", "agent" to agent, "zone" to zone)
        val ideas = v.optJSONArray("ideas") ?: JSONArray()
        val agents = v.optJSONArray("agents") ?: JSONArray()
        return Home(
            v.str("greeting"),
            List(ideas.length()) { ideas.getJSONObject(it) }.map { Idea(it.str("text"), it.str("sub"), it.strOrNull("thread")) },
            List(agents.length()) { agents.getJSONObject(it) }.associate { it.str("name") to it.str("state") },
            v.str("placeholder"),
        )
    }

    /** The run answering in a thread now, or null. */
    fun activeRun(agent: String, thread: String): String? =
        get("ai.languid.thread.activity", "agent" to agent, "thread" to thread).str("run").ifEmpty { null }

    fun rename(agent: String, thread: String, title: String) {
        post("ai.languid.thread.rename", JSONObject().put("agent", agent).put("thread", thread).put("title", title))
    }

    /** The agent's memory files, and the service's summary line for them. */
    fun files(agent: String): Pair<List<MemoryFile>, String> {
        val v = get("ai.languid.file.list", "agent" to agent)
        val a = v.optJSONArray("files") ?: JSONArray()
        return List(a.length()) { a.getJSONObject(it) }.filter { !it.optBoolean("blob", false) }.map {
            MemoryFile(it.str("path"), it.str("name").ifBlank { it.str("path").removePrefix("ai.languid.file/") }, it.str("description"), it.optInt("chars", 0), it.optBoolean("pinned", false), it.optBoolean("readOnly", false))
        } to v.str("summary")
    }

    /** One memory file's text, without its frontmatter. */
    fun readFile(agent: String, path: String): String = get("ai.languid.file.read", "agent" to agent, "path" to path).str("body")

    /** The agent's saved permissions mode (ask, auto or allow), and the modes in the service's words. */
    fun approvalMode(agent: String): Pair<String, List<Mode>> {
        val v = get("ai.languid.agent.describe", "agent" to agent)
        val a = v.optJSONArray("approvalModes") ?: JSONArray()
        return v.str("approval").ifBlank { "ask" } to List(a.length()) { a.getJSONObject(it) }.map { Mode(it.str("value"), it.str("label"), it.str("note")) }
    }

    fun setApprovalMode(agent: String, mode: String) {
        post("ai.languid.agent.setApproval", JSONObject().put("agent", agent).put("approval", mode))
    }

    fun picker(agent: String): Picker {
        val v = get("ai.languid.model.picker", "agent" to agent)
        fun model(o: JSONObject) = PickerModel(
            o.str("provider"), o.str("id"), o.str("name").ifBlank { o.str("id") },
            o.optJSONArray("levels")?.let { l -> List(l.length()) { l.getString(it) } } ?: emptyList(),
            o.strOrNull("reasoning"),
        )
        val g = v.optJSONArray("groups") ?: JSONArray()
        return Picker(
            model(v.optJSONObject("current") ?: JSONObject()),
            List(g.length()) { g.getJSONObject(it) }.map { grp ->
                val ms = grp.optJSONArray("models") ?: JSONArray()
                grp.str("label") to List(ms.length()) { model(ms.getJSONObject(it)) }
            },
        )
    }

    /** Put the agent on a model, or (no model) change only its reasoning. */
    fun setModel(agent: String, model: PickerModel?, reasoning: String?) {
        val body = JSONObject().put("agent", agent)
        if (model != null) body.put("provider", model.provider).put("model", model.id)
        if (reasoning != null) body.put("reasoning", reasoning)
        post("ai.languid.agent.setModel", body)
    }

    fun computers(): List<Computer> {
        val a = get("ai.languid.computer.list").optJSONArray("computers") ?: JSONArray()
        return List(a.length()) { a.getJSONObject(it) }.map { Computer(it.str("name"), it.optBoolean("online")) }
    }

    /** A voice recording into text (ai.languid.voice.transcribe). */
    fun transcribe(agent: String, audio: String, mimeType: String, seconds: Double): String =
        post("ai.languid.voice.transcribe", JSONObject().put("agent", agent).put("audio", audio).put("mimeType", mimeType).put("seconds", seconds)).str("text")

    /** The agent's threads, most recently active first: matching `q` (by name and messages), or only the archived ones. */
    fun threads(agent: String, zone: String, q: String = "", archived: Boolean = false): ThreadList {
        val query = mutableListOf("agent" to agent, "zone" to zone)
        if (q.isNotBlank()) query += "q" to q
        if (archived) query += "archived" to "true"
        val v = get("ai.languid.thread.list", *query.toTypedArray())
        val a = v.optJSONArray("threads") ?: JSONArray()
        return ThreadList(List(a.length()) { a.getJSONObject(it) }.map {
            ThreadInfo(it.str("rkey"), it.str("name"), it.str("updatedAt"), it.strOrNull("state"), it.str("preview"), it.strOrNull("stateLabel"), it.optBoolean("active"), it.str("when"), it.str("excerpt"))
        }, v.str("empty"))
    }

    /** Archive a thread or bring it back: what to show once it's archived. */
    fun archive(agent: String, thread: String, archived: Boolean): String =
        post("ai.languid.thread.archive", JSONObject().put("agent", agent).put("thread", thread).put("archived", archived)).str("done")

    /** Mark as good: read the mark (good null), save it through `message`, or clear it through `through`. */
    fun mark(agent: String, thread: String, good: Boolean? = null, message: String? = null, through: String? = null): Mark {
        val body = JSONObject().put("agent", agent).put("thread", thread)
        if (good != null) body.put("good", good)
        message?.let { body.put("message", it) }
        through?.let { body.put("through", it) }
        val v = post("ai.languid.thread.mark", body)
        return Mark(v.optBoolean("marked"), v.strOrNull("message"), v.strOrNull("through"), v.str("label"))
    }

    /** 👍 or 👎 on a reply, with a note: what to show once it's saved. */
    fun feedback(agent: String, thread: String, message: String, good: Boolean, note: String): String =
        post("ai.languid.thread.feedback", JSONObject().put("agent", agent).put("thread", thread).put("message", message).put("verdict", if (good) "good" else "bad").put("note", note)).str("saved")

    /** A thread as the service lays it out for apps; nothing is worked out here. */
    fun items(agent: String, thread: String): Items {
        val v = get("ai.languid.thread.getItems", "agent" to agent, "thread" to thread)
        return Items(
            turnsOf(v.optJSONArray("items") ?: JSONArray()), v.str("run").ifEmpty { null }, v.optInt("hidden", 0),
            v.optJSONObject("activity")?.str("label")?.ifBlank { null }, v.str("placeholder"), v.optBoolean("gradesPending", false),
            v.optJSONObject("feedback")?.let { FeedbackWords(it.str("good"), it.str("bad"), it.str("send")) }, v.str("hiddenLabel"),
        )
    }

    private fun turnsOf(a: JSONArray): List<Turn> =
        List(a.length()) { a.getJSONObject(it) }.mapNotNull {
            when (it.optString("kind")) {
                "you" -> Turn.User(it.str("text"), it.strOrNull("from"), it.optInt("images", 0))
                "routine" -> Turn.Routine(it.str("name"), it.str("goal"))
                "task" -> Turn.Task(it.str("title"), it.str("outcome"), it.str("reply"))
                "reply" -> {
                    val calls = it.optJSONArray("calls") ?: JSONArray()
                    Turn.Agent(
                        it.str("text"), it.optInt("steps", 0),
                        List(calls.length()) { i -> calls.getJSONObject(i) }.map { c -> Call(c.str("what"), c.str("call"), c.str("where"), c.str("status"), c.strOrNull("output")) },
                        it.strOrNull("error"), it.strOrNull("errorTone"),
                        it.str("stepsTitle"), it.str("stepsLabel"),
                        it.optJSONObject("grade")?.let(::gradeOf),
                        it.strOrNull("message"),
                    )
                }
                else -> null
            }
        }

    private fun gradeOf(g: JSONObject): Grade {
        val rows = g.optJSONArray("rows") ?: JSONArray()
        val na = g.optJSONObject("na")
        val titles = na?.optJSONArray("titles") ?: JSONArray()
        return Grade(
            g.optBoolean("pending", false), g.str("label"), if (g.has("passed")) g.optBoolean("passed") else null, g.str("head"),
            List(rows.length()) { rows.getJSONObject(it) }.map { GradeRow(it.str("text"), it.optBoolean("passed"), it.optBoolean("group"), it.optBoolean("item")) },
            na?.str("label").orEmpty(), List(titles.length()) { titles.optString(it) },
        )
    }

    /** Send a message. No `approval` field: the service applies the agent's own Permissions setting. */
    fun send(agent: String, thread: String?, prompt: String, images: List<Picture> = emptyList(), computer: String? = null): Started {
        val body = JSONObject()
            .put("agent", agent)
            .put("prompt", prompt)
            .put("clientMessageId", UUID.randomUUID().toString())
            .put("via", "android")
        if (thread != null) body.put("thread", thread)
        if (computer != null) body.put("computer", computer)
        if (images.isNotEmpty()) body.put("images", JSONArray(images.map { JSONObject().put("data", it.data).put("mimeType", it.mimeType) }))
        val v = post("ai.languid.agent.run", body)
        return Started(v.str("run"), v.str("thread"), v.optLong("since", 0))
    }

    fun run(run: String, since: Long): RunStatus {
        val v = get("ai.languid.agent.getRun", "run" to run, "since" to since.toString())
        val ev = v.optJSONArray("events") ?: JSONArray()
        return RunStatus(
            status = v.str("status"),
            events = List(ev.length()) { ev.getJSONObject(it) }.map { RunEvent(it.str("type"), it.strOrNull("text"), it.strOrNull("tool"), it.strOrNull("id"), it.strOrNull("arguments")) },
            next = v.optLong("next", since),
            partial = v.strOrNull("partial"),
            error = v.strOrNull("error"),
            stopped = v.optBoolean("stopped", false),
            queued = v.optJSONArray("queued")?.let { q -> List(q.length()) { q.getJSONObject(it) }.map { Queued(it.str("id"), it.str("text")) } } ?: emptyList(),
            unsent = v.optJSONArray("unsent")?.let { q -> List(q.length()) { q.getJSONObject(it).str("text") }.filter(String::isNotBlank) } ?: emptyList(),
        )
    }

    fun stop(run: String) {
        post("ai.languid.agent.stopRun", JSONObject().put("run", run))
    }

    /** What the agent waits on the owner for, all threads. */
    fun approvals(agent: String): List<Approval> {
        val a = get("ai.languid.approval.list", "agent" to agent).optJSONArray("approvals") ?: JSONArray()
        return List(a.length()) { a.getJSONObject(it) }.map {
            Approval(
                agent = agent,
                uri = it.str("uri"),
                thread = it.strOrNull("thread"),
                question = it.str("question"),
                sub = it.str("sub"),
                details = it.str("details"),
                alwaysLabel = it.strOrNull("alwaysLabel"),
                allowedTag = it.strOrNull("allowedTag"),
                createdAt = it.str("createdAt"),
                link = it.optJSONObject("link")?.let { l -> l.str("label").takeIf(String::isNotBlank)?.let { label -> l.str("url").takeIf { u -> u.startsWith("https://") }?.let { label to it } } },
            )
        }
    }

    /** What the owner answered lately for this agent, newest first. */
    fun answered(agent: String): List<Done> {
        val a = get("ai.languid.approval.listAnswered", "agent" to agent).optJSONArray("answered") ?: JSONArray()
        return List(a.length()) { a.getJSONObject(it) }.map { Done(agent, it.str("uri"), it.strOrNull("thread"), it.str("question"), it.str("sub"), it.str("answer"), it.str("answeredAt")) }
    }

    /** Allow (once or always) or deny one waiting action. The service saves any always-allow rule. */
    fun answer(a: Approval, approved: Boolean, always: Boolean = false) {
        val body = JSONObject().put("agent", a.agent).put("request", a.uri).put("approved", approved).put("via", "android")
        if (always) body.put("always", true)
        post("ai.languid.approval.answer", body)
    }
}
