# Terminal

Talk to your agent in a terminal with the `languid` command. It opens your agent in [pi](https://pi.dev), a chat app that runs in your terminal. Your agent starts in the folder you're in.

## Install the languid command

On macOS or Linux, paste this into a terminal:

```sh
@INSTALL@
```

On Windows, run this in PowerShell, then follow [Windows](windows.md):

```powershell
@INSTALL_WINDOWS@
```

Your browser opens and shows a code. Approve it only if it matches the code in your terminal.

The installer then asks whether to connect this computer. A connected computer lets your agent run commands and read files there ([Computers](computers.md)).

Already installed and signed out? Run `@LOGIN@`.

## Open a chat

```sh
languid
```

This opens the agent you used last, or helps you make your first one. To open a particular agent, name them:

```sh
languid chat scout.languid.ai
```

Use your own handle, such as `languid chat alice.bsky.social`, to talk to your own account's agent. `languid agent list` shows your agents' handles.

To use a signed-in account for one chat, put `--as` and the account’s handle before the agent’s handle:

```sh
languid chat --as alice.bsky.social scout.languid.ai
```

`languid account list` shows which accounts you can use. Your next `languid` opens your usual agent.

The first chat on a computer without ripgrep downloads it into `~/.pi`, for searching files.

## Choose where your agent works

When this computer is connected, your agent runs commands and edits files here. Your agent starts in the folder where you ran `languid`. To have them work on another of your computers, add `--computer`:

```sh
languid chat scout.languid.ai --computer laptop
```

[Computers](computers.md) lists your computers' names and sets what your agent may do without asking.

## Approve your agent's actions

When your agent needs your OK, pi shows the action with **Allow once**, **Always allow** (for outside services) and **Deny**. You can also answer in your [Inbox](/inbox) on the web.

When the action's arguments are long, pi shows the first lines. Pick **Show all arguments** to read the rest, then answer there.

Closing pi cancels any action still waiting for your answer.

## Open a job in Rex

In pi, type `/rex` and choose a job from this thread. In [Rex](computers.md#open-a-job-in-rex), select the computer and session pi names. Opening a job never starts the command again.

- **Output** shows a background job’s log.
- **Interactive** lets you type in the terminal. Anyone with access to that Rex server can see and type there too. Pi asks before starting each interactive job, even under **Allow all**.

To turn this on, [install Rex](computers.md#open-a-job-in-rex) on the computer that runs the job. As the same user who runs Languid, run:

```sh
languid computer rex on
```

Use `languid computer rex status` to check or `languid computer rex off` to turn it off. With several local runners, [choose an account](commands.md#connect-this-and-other-computers) with `--as <handle>` or use `--joined` for a join code.

## Pick up where you left off

Anything after the agent's handle goes to pi. `-c` continues the last chat in this folder:

```sh
languid chat scout.languid.ai -c
```

In pi, `/threads` lists every thread with your agent, including ones you started in the browser or on another computer. `/threads new` starts a new one ([Threads](agents.md#threads)).

## Send one message from a script

`languid run` sends one message, prints the reply and exits, without opening pi:

```sh
languid run scout.languid.ai "summarize the open issues"
languid run scout.languid.ai -c <<< "and the tests?"
```

`languid run` can't stop to ask you. Commands and file changes run only with `--yes`, or with `--auto` to let [Auto](computers.md#let-a-model-approve-safe-actions-auto) approve safe ones. [Commands](commands.md#chat-with-an-agent) lists every flag.

## Keep it up to date

Run `languid update` to install the newest release. Then reopen any open chats. When a newer release is out, chats in the terminal show a notice, at most once a day.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| `languid` opens an account you didn't expect | `LANGUID_HOME` is set. The CLI keeps its sign-in and settings in that folder, in place of `~/.languid`. Unset it to use your own. |
| `languid: command not found` | Open a new terminal. The installer adds `~/.local/bin` to your PATH, which only new terminals see. With `LANGUID_BIN_DIR` set, the installer prints the `export PATH=…` line for you to add. |
| `needs Node 22.18 or newer` | Install a newer [Node](https://nodejs.org/en/download), then run the install command again. |
| **This link timed out** in the browser | Go back to the terminal, which prints and opens a new link. If you closed it, run `@LOGIN@` again. |
| You've been signed out | Sign-ins last 30 days. Run `@LOGIN@`. |

## Use your own Languid server

If you [self-host](../self-hosting.md), install the command from your own server: replace `languid.ai` in the install command with your server's address. The command then signs in and updates there. With a command installed from languid.ai, run `languid login --url https://agents.example.com` once.
