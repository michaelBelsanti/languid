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

data class Session(val handle: String, val agents: List<String>, val handles: Map<String, String>, val labels: Map<String, String>)

data class ThreadInfo(val rkey: String, val name: String, val updatedAt: String)

sealed interface Turn {
    data class User(val text: String) : Turn
    data class Agent(val text: String, val steps: Int) : Turn
}

data class Approval(
    val agent: String,
    val uri: String,
    val thread: String?,
    val tool: String,
    val arguments: String,
    val intention: String?,
    val computer: String?,
    /** The service offers an always-allow rule for this call. */
    val canAlways: Boolean,
)

data class Started(val run: String, val thread: String, val since: Long)

data class RunEvent(val type: String, val text: String?, val tool: String?)

data class RunStatus(
    val status: String,
    val events: List<RunEvent>,
    val next: Long,
    val partial: String?,
    val error: String?,
    val stopped: Boolean,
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
        return Session(v.str("handle"), agents, v.strMap("agentHandles"), v.strMap("agentLabels"))
    }

    /** The agent's threads, most recently active first. */
    fun threads(agent: String): List<ThreadInfo> {
        val a = get("ai.languid.thread.list", "agent" to agent).optJSONArray("threads") ?: JSONArray()
        return List(a.length()) { a.getJSONObject(it) }.map { ThreadInfo(it.str("rkey"), it.str("name"), it.str("updatedAt")) }
    }

    fun turns(agent: String, thread: String): List<Turn> =
        parseTurns(get("ai.languid.agent.getContext", "agent" to agent, "thread" to thread).optJSONArray("messages") ?: JSONArray())

    /** Send a message. No `approval` field: the service applies the agent's own Permissions setting. */
    fun send(agent: String, thread: String?, prompt: String): Started {
        val body = JSONObject()
            .put("agent", agent)
            .put("prompt", prompt)
            .put("clientMessageId", UUID.randomUUID().toString())
            .put("via", "android")
        if (thread != null) body.put("thread", thread)
        val v = post("ai.languid.agent.run", body)
        return Started(v.str("run"), v.str("thread"), v.optLong("since", 0))
    }

    fun run(run: String, since: Long): RunStatus {
        val v = get("ai.languid.agent.getRun", "run" to run, "since" to since.toString())
        val ev = v.optJSONArray("events") ?: JSONArray()
        return RunStatus(
            status = v.str("status"),
            events = List(ev.length()) { ev.getJSONObject(it) }.map { RunEvent(it.str("type"), it.strOrNull("text"), it.strOrNull("tool")) },
            next = v.optLong("next", since),
            partial = v.strOrNull("partial"),
            error = v.strOrNull("error"),
            stopped = v.optBoolean("stopped", false),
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
                tool = it.str("tool"),
                arguments = it.str("arguments"),
                intention = it.strOrNull("intention"),
                computer = it.strOrNull("computer"),
                canAlways = it.has("always") && !it.isNull("always"),
            )
        }
    }

    /** Allow (once or always) or deny one waiting action. The service saves any always-allow rule. */
    fun answer(a: Approval, approved: Boolean, always: Boolean = false) {
        val body = JSONObject().put("agent", a.agent).put("request", a.uri).put("approved", approved).put("via", "android")
        if (always) body.put("always", true)
        post("ai.languid.approval.answer", body)
    }
}

// TODO(thin client): delete once the service returns a thread's turns for apps (desktop thread's
// "Service: a thread's turns for apps" step). Until then: fold tool calls into a step count and
// leave out user turns that are tagged system notes, as desktop/src/api.rs does.
fun parseTurns(messages: JSONArray): List<Turn> {
    val turns = mutableListOf<Turn>()
    var steps = 0
    fun textOf(m: JSONObject): String = when (val c = m.opt("content")) {
        is String -> c
        is JSONArray -> List(c.length()) { c.optJSONObject(it) }.filterNotNull()
            .filter { it.optString("type") == "text" }.joinToString("\n\n") { it.optString("text") }
        else -> ""
    }
    for (i in 0 until messages.length()) {
        val m = messages.optJSONObject(i) ?: continue
        when (m.optString("role")) {
            "user" -> {
                val text = textOf(m)
                if (text.isNotBlank() && !text.trimStart().startsWith("<")) turns += Turn.User(text)
                steps = 0
            }
            "assistant" -> {
                val content = m.optJSONArray("content")
                if (content != null) for (j in 0 until content.length()) {
                    if (content.optJSONObject(j)?.optString("type") == "toolCall") steps++
                }
                val text = textOf(m)
                if (text.isNotBlank()) {
                    turns += Turn.Agent(text, steps)
                    steps = 0
                }
            }
        }
    }
    return turns
}
