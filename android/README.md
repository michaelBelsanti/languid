# Languid for Android (experimental)

A native Android client for Languid in Kotlin and Jetpack Compose, in the Foot and shell design system (`docs/design-system.md`). It isn't released and isn't in `just check` or CI.

A thin client: it calls the same XRPC methods as the desktop app (`desktop/src/api.rs`) and holds no policy of its own. Messages carry no permissions mode; the service applies the agent's saved setting. Always allow is saved by the service.

What works:

- **Sign in** through the browser, as `languid login` does: the app shows a code and opens the sign-in page.
- **Home**: what waits on you, and the agent's latest threads.
- **Inbox**: every agent's waiting actions, with Allow, Always allow (when the service offers it) and Deny.
- **Agent switcher**: the agent's name in the page header. The dock holds Home, Inbox, Threads and New thread.
- **Threads** and **Chat**: a thread's history, new messages with the reply as it's written, Stop.
- **Markdown** in replies: headings, bold, italic, strikethrough, inline code, links (open in the browser), bullet and numbered lists, blockquotes, rules and fenced code. Selectable.
- **Notifications** (one channel, Needs you): a new approval on any agent, and a run you started finishing, while the app isn't on screen. WorkManager polls `ai.languid.approval.list` every 15 minutes (and the open app every 20 seconds); each approval is notified once. The title is the agent's label, the text the service's question as given; tapping opens the thread, or the Inbox. Notification permission is asked once, after sign-in. There's no push: that would need a server endpoint for FCM tokens.
- **Share**: text or a link shared from another app opens a new thread with it in the composer, for the selected agent.
- **Pull to refresh** on Home, Inbox and Threads.
- **Light and dark**, following the system.

## Build

Needs JDK 17+ and the Android SDK (platform 35). With Android Studio, open this folder. From a shell:

```sh
cd android
./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

