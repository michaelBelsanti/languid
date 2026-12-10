# Languid desktop (GPUI, experimental)

A native desktop client for Languid, built on [GPUI](https://github.com/zed-industries/gpui), Zed's UI framework. It's an experiment: it isn't released, isn't in `just check` or CI, and may change or go away.

What works so far:

- **Sign in** through your browser, the same way `languid login` does: the app shows a code, opens the sign-in page, and waits for you to approve. The sign-in is kept in the system keychain (Keychain on macOS, Secret Service on Linux, Credential Manager on Windows). Without a keychain it lasts until you quit.
- **The rail**, as on the web: the snail, Home, Inbox, Threads, Memory and Routines, then Settings and your account at the foot. Settings opens on the web; the rest are in the app.
- **Inbox**: what waits on you from every agent, with a count on the rail. Allow or deny each action there, or in the chat under the thread it came from.
- **Home**: what waits on you, and each agent's latest threads.
- **Memory**: the agent's blocks, with their size against the limit.
- **Routines**: when each runs, its last run, and a switch to turn it on or off.
- **Agent switcher**: your agents, from the header.
- **Threads**: the agent's threads, most recent first.
- **Chat**: a thread's history in markdown, and new messages with the reply appearing as it's written, the turning shell while the agent works and the step count when it's done. A routine's run shows as one line that opens to its goal. Copy sits under each reply and on each code block.
- **Light and dark**, following the system, in the Foot and shell design system (`docs/design-system.md`).

## Run it

You need Rust; `rust-toolchain.toml` picks the version GPUI needs (1.100 or later).

```sh
cd desktop-gpui
cargo run
```

On Debian or Ubuntu, install GPUI's libraries first:

```sh
sudo apt install build-essential pkg-config libfontconfig-dev libwayland-dev libxkbcommon-dev libxcb1-dev libxkbcommon-x11-dev libvulkan1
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
| Escape | Stop the agent's run |
| Cmd+K | Go to a thread, an agent or a page |
| Cmd+1 … Cmd+9 | Switch to that agent |
| Cmd+N | New thread |
| Cmd+Shift+Space | Quick ask, from any app: Languid comes forward on a new thread |
| Cmd+C | Copy the text you selected in a reply |

Notifications: each new approval posts a system notification with Allow and Deny on it. macOS delivers them only from an app bundle: build one with `scripts/bundle-mac.sh`, then `open "target/Languid Desktop.app"` (unsigned, so the first open is right-click, Open).

## Work on it without an account

`dev/mock_languid.py` is a stand-in service with two agents and a few threads. It approves a sign-in on its own and streams a canned reply, so you can work on the interface without a model:

```sh
python3 dev/mock_languid.py 8787 &
LANGUID_URL=http://127.0.0.1:8787 LANGUID_API_KEY=mock-token cargo run
```

## How it talks to Languid

Only through the public API ([docs/site/developer-api.md](../docs/site/developer-api.md)): `ai.languid.session.get`, `ai.languid.thread.list`, `ai.languid.agent.getContext` for a thread's history, `ai.languid.agent.run` to send (with `via: "desktop"`), and `ai.languid.agent.getRun`, polled, to follow the reply. Sign-in uses `/oauth/login/start` and `/oauth/login/poll`, as the CLI does.

`src/input.rs` is GPUI's own text field example (Apache-2.0), restyled.
