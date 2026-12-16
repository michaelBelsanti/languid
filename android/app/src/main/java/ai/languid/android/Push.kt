package ai.languid.android

import android.app.Activity
import android.content.Context
import android.os.Build
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import java.io.IOException

/**
 * Push over UnifiedPush, when the phone has a distributor (ntfy, for one): the service sends the same notices as the
 * web's browser push (a chat started here or on the web finished, a call waits on you) to the endpoint the distributor
 * gives, as a small Web Push message signed with its VAPID key (session.get vapidPublicKey). The message only wakes the
 * app, which asks the service what's new (notify.listPending) and shows it. Without a distributor, WorkManager's poll
 * (Notifier) is all there is; FCM would need a Firebase project.
 */
object Push {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("languid.push", Context.MODE_PRIVATE)

    /** The endpoint registered with the service, if any. */
    fun endpoint(ctx: Context): String? = prefs(ctx).getString("endpoint", null)

    /** Whether there's a distributor on the phone to push through. */
    fun available(ctx: Context): Boolean = UnifiedPush.getDistributors(ctx).isNotEmpty()

    /**
     * Use the phone's distributor (asking which once, when there are several) and register with the service's key.
     * Needs an Activity the first time; does nothing when there's no distributor or the service doesn't push.
     */
    fun enable(activity: Activity, vapid: String?) {
        if (vapid.isNullOrBlank() || !available(activity)) return
        UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { ok ->
            if (ok) UnifiedPush.register(activity, messageForDistributor = "Languid", vapid = vapid)
        }
    }

    /** Signing out: the service stops pushing here, and the distributor forgets the app. */
    fun disable(ctx: Context, login: Login?) {
        val was = endpoint(ctx)
        prefs(ctx).edit().clear().apply()
        try { UnifiedPush.unregister(ctx) } catch (_: RuntimeException) { /* no distributor saved */ }
        if (was != null && login != null) Thread {
            try { Client(login).unregisterDevice(was) } catch (_: IOException) { /* gone already, or offline: its pushes fail and drop it */ }
        }.start()
    }

    internal fun saveEndpoint(ctx: Context, url: String) = prefs(ctx).edit().putString("endpoint", url).apply()

    internal fun forget(ctx: Context) = prefs(ctx).edit().remove("endpoint").apply()

    /** Woken: show what the service has for this phone since the last wake, and the waiting approvals. */
    internal fun sync(ctx: Context) {
        val store = Store(ctx)
        val login = store.login() ?: return
        val client = Client(login)
        val p = prefs(ctx)
        val since = p.getLong("since", System.currentTimeMillis() - 10 * 60_000)
        try {
            val s = client.session()
            val label = { a: String -> s.labels[a]?.takeIf(String::isNotBlank) ?: a }
            val notices = client.pending(since)
            // Approvals go through the Inbox's list, so each has Allow and Deny and is shown once.
            if (store.notifyApprovals && notices.any { it.kind == "approval" }) Notifier.approvals(ctx, s.agents.flatMap { client.approvals(it) }, label)
            for (n in notices) when (n.kind) {
                "approval" -> {}
                "reply" -> if (store.notifyReplies) Notifier.finished(ctx, n.id, label(n.agent), n.text, n.agent, n.thread)
                // What an agent sent with notify: its title and text.
                else -> Notifier.notice(ctx, n.id, n.title, n.text, n.agent, n.thread)
            }
            notices.maxOfOrNull { it.at }?.let { p.edit().putLong("since", it).apply() }
        } catch (_: IOException) {
            // Offline or signed out: the next wake, or the poll, catches up.
        }
    }
}

/** The distributor's events: a new endpoint goes to the service, a message syncs, an unregistration forgets it. */
class PushReceiver : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val ctx = applicationContext
        val keys = endpoint.pubKeySet ?: return
        val login = Store(ctx).login() ?: return
        Thread {
            try {
                Client(login).registerDevice(endpoint.url, keys.pubKey, keys.auth, "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                Push.saveEndpoint(ctx, endpoint.url)
            } catch (_: IOException) {
                // Not registered (offline, or the service doesn't push): the poll still runs; the next start tries again.
            }
        }.start()
    }

    override fun onMessage(message: PushMessage, instance: String) {
        val ctx = applicationContext
        Thread { Push.sync(ctx) }.start()
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        Push.forget(applicationContext)
    }

    override fun onUnregistered(instance: String) {
        Push.forget(applicationContext)
    }
}
