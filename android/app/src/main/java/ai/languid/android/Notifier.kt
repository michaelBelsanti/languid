package ai.languid.android

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.flow.MutableSharedFlow
import java.util.concurrent.TimeUnit

/** An approval answered outside the app (Allow or Deny on a notification): the open app drops it from the Inbox at once. */
object Events {
    val answered = MutableSharedFlow<String>(extraBufferCapacity = 16)
}

/** Whether a Languid screen is on show; set by MainActivity. Nothing is notified while it is. */
object Visible {
    @Volatile var on = false
}

/**
 * Notifications: a waiting approval (any agent) and a finished run, while the app isn't on screen. Pushed through
 * UnifiedPush when the phone has a distributor (Push.kt); WorkManager polls ai.languid.approval.list every 15 minutes
 * either way. Title and text are the service's words as given.
 */
object Notifier {
    private const val CHANNEL = "needs_you"
    private const val WORK = "approvals"
    const val EXTRA_AGENT = "languid.agent"
    const val EXTRA_THREAD = "languid.thread"
    private const val EXTRA_REQUEST = "languid.request"
    private const val EXTRA_APPROVED = "languid.approved"
    private const val ACTION_ANSWER = "ai.languid.android.ANSWER"
    /** The light theme's ink (Theme.kt Light.fg). */
    private const val INK = 0xFF1C1A17.toInt()

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("languid.notify", Context.MODE_PRIVATE)

    fun allowed(ctx: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    /** Ask for the permission once, after sign-in. */
    fun shouldAsk(ctx: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !allowed(ctx) && !prefs(ctx).getBoolean("asked", false)

    fun markAsked(ctx: Context) {
        prefs(ctx).edit().putBoolean("asked", true).apply()
    }

    private fun channel(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Approval requests", NotificationManager.IMPORTANCE_DEFAULT))
    }

    fun schedule(ctx: Context) {
        channel(ctx)
        val req = PeriodicWorkRequestBuilder<ApprovalWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, req)
    }

    fun cancelAll(ctx: Context) {
        WorkManager.getInstance(ctx).cancelUniqueWork(WORK)
        NotificationManagerCompat.from(ctx).cancelAll()
        prefs(ctx).edit().remove("seen").apply()
    }

    /**
     * The approvals waiting now. Each new one is notified once, unless the app is on screen (then it's only marked seen).
     * The seen set is trimmed to what's still waiting, so it stays small.
     */
    fun approvals(ctx: Context, list: List<Approval>, label: (String) -> String) {
        val p = prefs(ctx)
        val seen = p.getStringSet("seen", emptySet()).orEmpty()
        if (!Visible.on) list.filter { it.uri !in seen }.forEach { a ->
            post(ctx, a.uri.hashCode(), label(a.agent), a.question, a.agent, a.thread, request = a.uri)
        }
        p.edit().putStringSet("seen", list.map { it.uri }.toSet()).apply()
    }

    fun answered(ctx: Context, a: Approval) = NotificationManagerCompat.from(ctx).cancel(a.uri.hashCode())

    /**
     * A chat finished while the app was away: the reply's text, as written. One notification per thread, so the
     * app's own and a push for the same reply are one, alerting once.
     */
    fun finished(ctx: Context, key: String, title: String, text: String, agent: String, thread: String?) {
        if (Visible.on || text.isBlank()) return
        post(ctx, (thread?.let { "reply:$it" } ?: key).hashCode(), title, text, agent, thread)
    }

    /** What an agent sent with notify, pushed: its title and text, opening its thread or the agent. */
    fun notice(ctx: Context, id: String, title: String, text: String, agent: String, thread: String?) {
        if (Visible.on || text.isBlank()) return
        post(ctx, "notice:$id".hashCode(), title, text, agent, thread)
    }

    /** Allow or Deny from the notification itself: answered by [AnswerReceiver]. */
    private fun answerIntent(ctx: Context, id: Int, agent: String, request: String, approved: Boolean): PendingIntent {
        val i = Intent(ctx, AnswerReceiver::class.java).setAction(ACTION_ANSWER)
            .putExtra(EXTRA_AGENT, agent).putExtra(EXTRA_REQUEST, request).putExtra(EXTRA_APPROVED, approved).putExtra("id", id)
        return PendingIntent.getBroadcast(ctx, id * 2 + if (approved) 1 else 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** The notification an answer came from, and what to send. */
    internal fun answerOf(i: Intent): Triple<Int, Approval, Boolean>? {
        if (i.action != ACTION_ANSWER) return null
        val agent = i.getStringExtra(EXTRA_AGENT) ?: return null
        val request = i.getStringExtra(EXTRA_REQUEST) ?: return null
        return Triple(i.getIntExtra("id", 0), Approval(agent, request, null, "", "", "", null), i.getBooleanExtra(EXTRA_APPROVED, false))
    }

    private fun post(ctx: Context, id: Int, title: String, text: String, agent: String, thread: String?, request: String? = null) {
        if (!allowed(ctx)) return
        channel(ctx)
        val open = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_AGENT, agent)
            .putExtra(EXTRA_THREAD, thread)
        val pi = PendingIntent.getActivity(ctx, id, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val b = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            // Ink, not the system's Material blue, for the icon and the Allow, Deny and Open actions.
            .setColor(INK)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
        if (request != null) {
            b.addAction(0, "Allow", answerIntent(ctx, id, agent, request, true))
            b.addAction(0, "Deny", answerIntent(ctx, id, agent, request, false))
            b.addAction(0, "Open", pi)
        }
        val n = b.build()
        try {
            NotificationManagerCompat.from(ctx).notify(id, n)
        } catch (_: SecurityException) {
            // Permission withdrawn between the check and the post.
        }
    }
}

/** Allow or Deny tapped on a notification: answer it with the stored sign-in, then clear the notification. */
class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val (id, approval, approved) = Notifier.answerOf(intent) ?: return
        val login = Store(context).login() ?: return
        val done = goAsync()
        Thread {
            try {
                Client(login).answer(approval, approved)
                NotificationManagerCompat.from(context).cancel(id)
                Events.answered.tryEmit(approval.uri)
            } catch (_: java.io.IOException) {
                // Not answered (offline, or already answered elsewhere): the notification stays, and Open still works.
            } finally {
                done.finish()
            }
        }.start()
    }
}

/** Every 15 minutes while signed in: read every agent's waiting approvals and notify the new ones. */
class ApprovalWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val store = Store(applicationContext)
        val login = store.login() ?: return Result.success()
        if (!store.notifyApprovals) return Result.success()
        val client = Client(login)
        return try {
            val s = client.session()
            val all = s.agents.flatMap { client.approvals(it) }
            Notifier.approvals(applicationContext, all) { s.labels[it]?.takeIf(String::isNotBlank) ?: it }
            Result.success()
        } catch (e: ApiError) {
            if (e.unauthorized) Result.success() else Result.retry()
        } catch (_: Offline) {
            Result.retry()
        }
    }
}
