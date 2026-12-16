# Languid for Android (experimental)

A native Android client for Languid in Kotlin and Jetpack Compose, in the Foot and shell design system (`docs/design-system.md`). Experimental: signed APKs are served at https://languid.ai/android/languid.apk ([docs/site/android.md](../docs/site/android.md)); it isn't on Google Play and isn't in `just check` or CI.

A thin client: it calls the same XRPC methods as the desktop app (`desktop/src/api.rs`) and holds no policy of its own. Its words come from the service too: a thread's `stateLabel` and `active` (thread.list), the open thread's `activity` and `placeholder` and each reply's `stepsTitle` and `stepsLabel` (thread.getItems), Home's `placeholder`, the permissions modes (agent.describe `approvalModes`), `credit` (session.get) and Memory's `summary` and file `name` (file.list), all made in `src/app-view.ts`. An empty list shows its page's icon, faint, and no sentence. Messages carry no permissions mode; the service applies the agent's saved setting. Always allow is saved by the service.

What works (0.4.1):

- **Sign in** through the browser, as `languid login` does: the app shows a code and opens the sign-in page. **Self-hosting?** signs in at another Languid's address.
- **Header**: one header on every tab: the page's title at the top left (Threads, Inbox, New thread, Settings) and the account icon at the top right, which opens Settings. Switching agents is rare, so the agents are listed there, with New agent and the agent's settings on the web. The message box names the current agent.
- **Dock**: one pill with Threads, Inbox and New thread, icons only; the current one sits on a tint, Inbox shows its count.
- **Threads** (where the app opens): Active, All and Archived (`thread.list` `archived`), grouped by the service's `when` in the phone's time zone; the search is the service's (`q`, names and messages, with each match's `excerpt`); each row with its state, its first line unless that's the title, and age; and the message box to start a thread.
- **Inbox**: Approvals (every agent's, each card saying Approval request and when, opening its thread, with Details folded, Allow, Always allow when the service offers it, and Deny) and Done (every agent's answered requests from `approval.listAnswered`, with the answer and when, opening their thread). When the service tags a request (`allowedTag`, "Allowed 4 times"), Always allow comes first, filled; a request with a `link` (a site draft's Preview) opens it in the browser.
- **New thread**: the service's greeting and ideas, and the message box.
- **Thread**: back, title, agent and state; ⋯ to Rename, Archive (`thread.archive`, a toast with Undo), Mark as good (`thread.mark`, its label the service's), Agent settings on the web, and Stop. Older entries getItems left out are said in its `hiddenLabel`. The open thread reads `thread.getItems` again every 3 seconds after a change and every 10 when quiet, and follows any run getItems names (`run`), wherever it started. A run is drawn once, from getItems: its turn's steps open, the running one marked, then the words being written (`getRun.partial`) and Working. Messages typed meanwhile join the run as getRun's `queued`, shown as Queued; ones the run ends without taking (`unsent`) go back in the message box. A finished turn's work folds to "N steps" ("· N didn't work" when a step failed) and opens into every step the service lists, each on two lines (its whole title, then the tool and computer); tap a step for the call and its output. A failed turn's reason stays beside its steps.
- **Composer**: + for Camera, Photos (up to 4 pictures), the agent's Model and Permissions (back returns to the page), and the thread's computer; voice through `voice.transcribe`; Send, or Stop while a run goes.
- Under a turn's last reply: 👍 and 👎 (`thread.feedback`, asking the service's question from getItems `feedback`, saved to the owner's holdout as the chat saves it), **Copy**, and **Correct** (the web's /correct page). Beside it, a graded reply's **grade** (getItems `grade`, the web margin's data from `chatGrades`): the check or X and the share passed, opening to each grader; the arc while `gradesPending`, when the thread is read every 3 seconds.
- **Markdown** in replies: headings, bold, italic, strikethrough, inline code, links (open in the browser), bullet and numbered lists, blockquotes, rules and fenced code. Selectable. Fenced code scrolls sideways, with Copy and Wrap under it.
- **Notifications** (one channel, Approval requests, with the snail mark, in ink): a new approval on any agent, with Allow and Deny on the notification, and a chat started on the phone or the web finishing, while the app isn't on screen. Each can be turned off in Settings. **Push** goes through UnifiedPush (`Push.kt`, connector 3.0.10) when the phone has a distributor such as ntfy: the app registers its endpoint and Web Push keys with `notify.registerDevice` (signed with session.get's `vapidPublicKey`); the service sends the same notices as the web's browser push, with the same caps, as a small RFC 8291 message through safeFetch; the app wakes, asks `notify.listPending`, and shows them (approvals through approval.list, so each is shown once with its buttons). WorkManager still polls `ai.languid.approval.list` every 15 minutes (and the open app every 20 seconds) as the fallback. Sign out unregisters. FCM would need a Firebase project; not set up.
- **Share**: text or a link shared from another app opens a new thread with it in the composer, for the selected agent.
- **Pull to refresh** on Threads and Inbox.
- **Settings**: agents (tap one to switch); for the current agent, **Model** (the service's menu from `ai.languid.model.picker`: reasoning, then Favorites, Languid, Recent and All models; `agent.setModel`), **Permissions** (Ask first, Auto, Allow all; `agent.setApproval`), **Memory** (the agent's files from `file.list`, Pinned then Not pinned, each opening to its text from `file.read`; editing is on the web) and More settings on the web; notifications, theme (System, Light, Dark), Models and keys and Languid on the web, Sign out.

Not here: routines (Cameron, 2026-12-10: they should rarely be managed), pinning or editing memory (no owner method for pinning yet; editing is on the web), and files other than pictures.

## Build

Needs JDK 17+ and the Android SDK (platform 35). With Android Studio, open this folder. From a shell:

```sh
cd android
./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk
```

## Release

`just android-release` builds `app-release.apk` (R8-shrunk) signed with Languid's release key and checks it with `apksigner`. The key is a PKCS12 keystore in the secrets source (`ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`), never in git; without it, the release build is unsigned. `just android-release --publish`, from a clean worktree at `origin/main`, puts the APK on the host's volume (`/data/nimbus/downloads/languid.apk`), which `/android/languid.apk` serves. Bump `versionCode` and `versionName` in `app/build.gradle.kts` (and `BuildInfo.VERSION`) first: Android installs over the old app only with a higher `versionCode` and the same key.
