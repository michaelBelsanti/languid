package ai.languid.android

import android.content.Context

/** The sign-in and the app's own settings, kept in the app's private storage (only this app can read it). */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("languid", Context.MODE_PRIVATE)

    fun login(): Login? {
        val url = prefs.getString("url", null) ?: return null
        val token = prefs.getString("token", null) ?: return null
        return Login(url, token, prefs.getString("handle", "").orEmpty())
    }

    fun save(l: Login) {
        prefs.edit().putString("url", l.url).putString("token", l.token).putString("handle", l.handle).apply()
    }

    fun forget() {
        prefs.edit().remove("token").apply()
    }

    var agent: String?
        get() = prefs.getString("agent", null)
        set(v) { prefs.edit().putString("agent", v).apply() }

    /** Notify on approval requests. */
    var notifyApprovals: Boolean
        get() = prefs.getBoolean("notifyApprovals", true)
        set(v) { prefs.edit().putBoolean("notifyApprovals", v).apply() }

    /** Notify when a reply you started is ready. */
    var notifyReplies: Boolean
        get() = prefs.getBoolean("notifyReplies", true)
        set(v) { prefs.edit().putBoolean("notifyReplies", v).apply() }

    /** system, light or dark. */
    var theme: String
        get() = prefs.getString("theme", "system") ?: "system"
        set(v) { prefs.edit().putString("theme", v).apply() }
}
