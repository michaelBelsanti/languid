package ai.languid.android

import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import android.content.Intent

class MainActivity : ComponentActivity() {
    private val model: AppModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        // Draw under both system bars on the app's own background: no scrim or tinted strip behind the gesture bar.
        val bars = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
            window.isStatusBarContrastEnforced = false
        }
        setContent { LanguidTheme(model.theme) { App(model) } }
        if (savedInstanceState == null) handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onStart() {
        super.onStart()
        Visible.on = true
        model.resumed()
    }

    override fun onStop() {
        Visible.on = false
        super.onStop()
    }

    /** Text shared from another app starts a new thread with it in the composer; a tapped notification opens its thread (or the Inbox). */
    private fun handle(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND) {
            val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
            val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().trim()
            val shared = if (subject.isNotEmpty() && subject !in text) "$subject\n$text".trim() else text
            if (shared.isNotEmpty()) model.share(shared)
            return
        }
        val agent = intent?.getStringExtra(Notifier.EXTRA_AGENT) ?: return
        model.openFrom(agent, intent.getStringExtra(Notifier.EXTRA_THREAD))
    }
}
