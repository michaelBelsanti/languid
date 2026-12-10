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
        setContent { LanguidTheme { App(model) } }
        if (savedInstanceState == null) handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onStart() {
        super.onStart()
        Visible.on = true
    }

    override fun onStop() {
        Visible.on = false
        super.onStop()
    }

    /** A tapped notification opens its thread (or the Inbox). */
    private fun handle(intent: Intent?) {
        val agent = intent?.getStringExtra(Notifier.EXTRA_AGENT) ?: return
        model.openFrom(agent, intent.getStringExtra(Notifier.EXTRA_THREAD))
    }
}
