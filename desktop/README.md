# Languid desktop (GPUI, experimental)

A native desktop client for Languid, built on [GPUI](https://github.com/zed-industries/gpui), Zed's UI framework. It's an experiment: it isn't in `just check` or CI, and may change or go away. Testers download builds from [languid.ai/docs/desktop](https://languid.ai/docs/desktop). Read the [Desktop release notes](CHANGELOG.md) for changes by version.

What works so far:

- **Sign in** through your browser, the same way `languid login` does: the app shows a code, opens the sign-in page, and waits for you to approve. The sign-in is kept in the system keychain (Keychain on macOS, Secret Service on Linux, Credential Manager on Windows). Without a keychain it lasts until you quit.
- **Switch accounts** at the bottom of the sidebar. Choose **Add an account**, approve in your browser, then choose a handle to switch back. **Sign out** removes only the current account. The browser keeps its own sign-in. Desktop keeps both panes, drafts and pending messages separate for each account until you sign out or quit. Only the current account sends system notifications.
- **The rail**, as on the web: the snail, Home, Inbox, Threads, Memory, Routines and Bluesky, then Settings and your account at the foot. Settings opens on the web; the rest are in the app. Choose the panel icon above Settings to show labels. Desktop remembers the choice on this computer and temporarily hides labels if you zoom in too far to fit them.
- **Inbox**: what waits on you from every agent, with a count on the rail. Allow or deny each action there, or in the chat under the thread it came from.
- **Home**: what waits on you, and each agent's latest threads.
- **Memory**: the agent's blocks, with their size against the limit.
- **Routines**: when each runs, its last run, and a switch to turn it on or off.
- **Bluesky**: your own Following and Notifications, a post box with the count left, Reply, Repost and Like, and Load more, from `ai.languid.bluesky.getFeed` and `.act`. Reconnect opens /bluesky in the browser.
- **Agent switcher**: click the agent’s name in the header to switch agents, pick a model or change permissions.
- **Messages**: on Home and in either chat pane, **+** attaches images. Send appears when you type. Enter also sends an image on its own.
- **Dictation**: click the mic, speak and choose **Done**. **Cancel** or Escape discards the recording. After four minutes the mic stops automatically. Finished recordings go to your service for [transcription](../docs/site/speech-to-text.md), which uses credit like the web mic. The text goes into the draft for review. Undo removes it. Switching threads dismisses dictation.
- **Threads**: the agent's threads, most recent first.
- **Chat**: a thread's history in markdown, and new messages with the reply appearing as it's written, the turning shell while the agent works and a step count you can open. If a reply stops early, the reason stays with the steps. A routine's run shows as one line that opens to its goal. Copy sits under each reply and on each code block. Wrap changes how long lines appear and preserves the copied text.
- **Open in Rex**: choose the terminal icon in the thread header, then choose a job. The count shows running jobs. Finished jobs stay in the menu below them. On Mac, if Rex is running with Remote Control on, Desktop can take you straight to the local tab. Otherwise, select the computer and session shown beside the job. You can view the log or type in an interactive terminal. Opening a job never repeats the command.
- **Light and dark**, following the system, in the Foot and shell design system (`docs/design-system.md`).

## Work in two threads

Choose **Split** to keep two chats open. Ctrl+Tab moves the cursor to the other chat. When the sidebar won’t fit, **Threads** opens search. Use **Threads** on the right to pick another thread. Each pane has an agent switcher. On a narrow window, the second chat moves below the first. **Hide split** keeps the second pane ready for next time.

Switch threads while a reply arrives. When you come back, Languid follows the reply again. If a restart changes the run ID, the chat shows **Reconnecting…** until the next thread refresh. Keep typing. The app keeps your draft and doesn’t resend your message. Scroll up to read earlier messages, then choose **Jump to latest** when you’re ready. Quick Ask opens a separate window for a new thread with the main pane’s agent.

Drafts, pasted images, pending sends and reading positions stay in memory for each pane until you quit or sign out. Send follow-ups while **Sending…** appears. **Cancel** removes a **Queued** message before delivery starts. **New thread** also lists any first messages still waiting for a thread.

Each thread sends in order. The receipt or the same `clientMessageId` in saved history confirms delivery. If neither arrives, the queue pauses. **Retry** uses the same key to prevent duplicates. With no follow-ups waiting, **Edit** puts the message back in an empty composer. Sending an edited message starts a separate delivery.

## Release a build

Bump `version` in `Cargo.toml` and `Cargo.lock`. At the top of [CHANGELOG.md](CHANGELOG.md), add a `## x.y.z` heading, the date and a short list of changes starting with `- `. Push the notes and version together. The official build checks the committed notes and any existing tag before compiling.

On the Apple silicon signing Mac, in a fresh worktree of `origin/main`, run `pnpm install --frozen-lockfile` and `just desktop-release --publish`. Docker needs `linux/amd64` emulation. Without `--publish`, `just desktop-release` only builds for Mac on macOS or Linux and Windows on Linux. Use `--linux-windows` for the latter on a Mac. Outputs go to `desktop/target/release-dist`. The Windows cross-build uses mingw-w64 and the Windows SDK shader compiler under Wine.

The publisher signs local archives, checks their immutable HTTPS URLs byte for byte, then writes [release.software](https://release.software/) records in one transaction in the `languid.ai` repo: project `languid-desktop`, a new manifest, version `languid-desktop:<version>` and channel `languid-desktop:latest`. Only the channel moves. Each new version’s `changelog` points to its section on Tangled at the build commit. The first two signed releases (0.0.9 and 0.0.10) link to notes through `software.release.bulletin` documents so their original versions and CIDs stay intact.

After switching `/desktop/download/<platform>` and `/desktop/release.json` for manual installs, the publisher pushes an annotated `desktop-v<version>` tag on the build commit. Its message contains just that version’s notes and the link. If interrupted after signing, retry `just desktop-release --resume` in that checkout with the same files. Never move a tag or re-sign downloaded bytes. If only the tag push failed, retry `node scripts/desktop-publish.ts tag <version>` in the original clean release checkout while the version is latest. `node scripts/desktop-publish.ts verify <version>` rechecks local files, downloads, records and the remote tag without publishing.

The manifest uses `software.release.defs#httpArtifact`. Each artifact has a raw CIDv1 with SHA-256 and an `ai.languid.desktop.signature` metadata fragment. The [schema](../lexicons/ai.languid.desktop.signature.json) specifies the signed bytes. The [pinned Ed25519 public key](release/public-key.txt) is independent of both the download host and the PDS. A compromised server could withhold a release or replay a genuine one newer than the installed version, but cannot authorize new bytes. Losing the signing key requires a trusted manual update. Never generate a replacement during a build.

On a Mac, the first install still needs a trusted copy. The bundle has an ad hoc code seal, not Apple notarization. Official Apple silicon apps in Applications that belong to the current user can opt into automatic updates. On quit the app checks the archive again, unpacks only the four expected files, checks the seal, ID, version and architecture, then swaps bundles atomically. No privileged helper. If the new app won’t open, restore the previous bundle from `~/Library/Caches/LanguidDesktop/previous-<version>-*/` if available, then turn off updates. A force quit skips installation. Windows, Linux and custom services keep manual downloads.

To rehearse a Mac swap on temporary copies, set `DESKTOP_OLD_ZIP`, `DESKTOP_OLD_VERSION` and `DESKTOP_NEW_ZIP`, then run `cargo test --locked rehearse_swap -- --ignored` in `desktop`. After publishing, `cargo test --locked live_signed_mac_release -- --ignored` runs the app’s actual resolver and downloader without installing anything.

## Run it

You need Rust; `rust-toolchain.toml` picks the version GPUI needs (1.100 or later).

```sh
cd desktop
cargo run
```

On Debian or Ubuntu, install GPUI's libraries first:

```sh
sudo apt install build-essential pkg-config libasound2-dev libfontconfig-dev libwayland-dev libxkbcommon-dev libxcb1-dev libxkbcommon-x11-dev libvulkan1
```

On macOS you need Xcode's command line tools (`xcode-select --install`). The Metal shaders compile when the app starts (GPUI's `runtime_shaders`), so the Metal toolchain isn't needed.

| Setting | What it does |
| --- | --- |
| `LANGUID_URL` | Another Languid service, such as a self-hosted one. Default `https://languid.ai`. |
| `LANGUID_API_KEY` | With `LANGUID_URL`, use a developer API key (Settings → API keys) instead of signing in. |
| `LANGUID_AGENT` | The agent to open first. |
| `LANGUID_THEME` | `light` or `dark`, instead of following the system. |

Shortcuts (Cmd on a Mac, Ctrl elsewhere):

| Keys | What it does |
| --- | --- |
| Enter, Shift+Enter | Send; a new line in the message |
| Escape | Cancel dictation, close a menu or stop the agent’s run |
| Cmd+K | Search thread names and messages, switch agents or open a page. Choose a matching excerpt to jump to the message. |
| Cmd+F | Find text in the open thread. Escape closes Find. |
| Cmd+G / Cmd+Shift+G | Next or previous matching message. Enter and Shift+Enter also work in Find. |
| Ctrl+Tab | Focus the other chat |
| Cmd+1 … Cmd+9 | Switch to that agent |
| Cmd+N | New thread |
| Cmd+B | Show or hide labels beside the icons on the left |
| Cmd+D | Show or hide the second chat |
| Cmd+Shift+Space | Quick Ask from any app. Escape dismisses the window |
| Cmd+C | Copy the text you selected in a reply |
| Cmd+Z / Cmd+Shift+Z | Undo or redo an edit in the current field. Sending or switching threads clears the field’s undo history. |
| Option+Left / Option+Right | Move by word. Hold Shift to select. Use Ctrl instead of Option outside macOS. |
| Option+Backspace / Option+Delete | Delete the previous or next word. |

Notifications: each new approval posts a system notification with Allow and Deny on it. macOS delivers them only from an app bundle: build one with `scripts/bundle-mac.sh`, then `open "target/Languid Desktop.app"` (locally signed, not notarized).

## Work on it without an account

`dev/mock_languid.py` is a stand-in service with two agents and a few threads. It approves a sign-in on its own and streams a canned reply, so you can work on the interface without a model:

```sh
python3 dev/mock_languid.py 8787 &
LANGUID_URL=http://127.0.0.1:8787 LANGUID_API_KEY=mock-token cargo run
```

## Test with the mock service

From `desktop`, run:

```sh
cargo test --locked
python3 -B -m unittest discover -s dev
LANGUID_THEME=light python3 -B dev/smoke.py
LANGUID_THEME=dark python3 -B dev/smoke.py
```

The smoke test needs a graphical session. It draws hidden native windows against a temporary loopback service. It adds a second account with the same agent names, cancels sign-in, switches during queued sends and checks each account’s drafts and credentials. It uses synthetic audio instead of a microphone. It checks dictation, cancellation, recovery from a 503 at startup, Unicode editing and undo, finding a reply, scroll restoration, two simultaneous replies, Quick Ask, sign-out and a retry after the mock accepts a message but drops the receipt. For a manual test, start the mock with `--fail-first-send --send-delay 1 --items-delay .4`.

## How it talks to Languid

Only through the public API ([docs/site/developer-api.md](../docs/site/developer-api.md)): `ai.languid.session.get`, `ai.languid.thread.list`, `ai.languid.thread.getItems` for history and the current run, `ai.languid.voice.transcribe` for dictated drafts, `ai.languid.agent.run` to send (with `via: "desktop"`), and `ai.languid.agent.getRun`, polled, to follow the reply. Sign-in uses `/oauth/login/start` and `/oauth/login/poll`, as the CLI does.

Desktop shows only the jobs the service includes in `thread.getItems.rexJobs`. **Open in Rex** sends `agent`, `thread` and `job` once to `ai.languid.thread.openRex`. Desktop checks the returned computer and session name. On Mac it looks up the matching active job tab locally and asks the running Rex app to select that tab. If it can’t, Desktop offers the session name with Copy. The mock smoke never calls Rex. Try the success and failure paths in the mock’s **Why the build fails on CI** thread.

`src/input.rs` is GPUI's own text field example (Apache-2.0), restyled.
