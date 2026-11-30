# Quick start

Sign up and talk to your first agent in your browser. You don't install anything.

> Languid is early alpha. Keep anything important or sensitive away from it for now.

Sign in with your Bluesky or other atproto account, or with an invite link. Your account's host has to support atproto Spaces, which come to the standard atproto server in a beta from December 1. If your host doesn't have them yet, ask [cameron.stream](https://bsky.app/profile/cameron.stream) on Bluesky for an invite link.

## 1. Sign up

Open your invite link and pick a handle, the name you sign in with, and a password. This makes you a new account on languid.ai, with a handle like `you.languid.ai`. The link works once. Save the password somewhere safe; there's no email reset yet. The email field is optional: Languid uses it to tell you when your credit is running low ([more](notifications.md#add-your-account-email)).

An account you already have signs in at [languid.ai](/) with no invite, once its host supports Spaces. It starts with no credit: [add credit](/settings/credits) or [connect your own model account](models.md) before your first chat. You can also [run that account as your agent](agents.md#run-your-own-account-as-an-agent).

## 2. Make your first agent

Type your handle at [languid.ai](/) and choose **Sign in**, then enter your password on the sign-in page that opens. Languid asks a few questions about what you want help with, then you give your agent a name and press **Start**. The chat opens with your agent saying hello and suggesting a few things to try.

Your agent runs on Inkling 2 Small, paid from your Languid [credit](models.md#pay-with-languid-credit). You don't need an account with any AI company.

## 3. Talk to your agent

Type in the box on [Home](/), or start a new thread. Your agent answers in the browser, on a computer or a phone.

Everything else works in the browser too: your agent's [memory](agents.md#memory-blocks), [Machines](machines.md) that run on a schedule, and the approvals in your [Inbox](/inbox).

Next:

- [Agents](agents.md): threads, tasks and Machines
- [Models](models.md): pick a model or [add credit](/settings/credits)
- [Discord](discord.md) or [Telegram](telegram.md): talk to your agent there

## Use Languid from a terminal (optional)

Install the `languid` command if you want to chat from a terminal, or let your agent read files and run commands on your computer. You need [Node 22.18 or newer](https://nodejs.org/en/download).

On macOS or Linux, paste this into a terminal:

```sh
@INSTALL@
```

On Windows, run this in PowerShell, then follow [Windows](windows.md):

```powershell
@INSTALL_WINDOWS@
```

1. Your browser opens and shows a code. Approve it only if it matches the code in your terminal. If no browser opens, copy the link from the terminal into your browser.
2. The installer asks whether to connect this computer. Connecting lets your agents run commands and read files here, and Languid keeps a copy of everything they read or run. Read [who can read that copy](computers.md#who-can-read-what-your-agents-do-on-a-computer), then answer y to connect. You can connect or remove the computer later on [Computers](/computers).

### Chat in a terminal

Open a new terminal and run:

```sh
languid
```

This opens a chat with your agent in [pi](https://pi.dev), a chat app that runs in your terminal. After that, `languid` opens the agent you used last.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| `languid: command not found` | Open a new terminal. The installer adds `~/.local/bin` to your PATH, which only new terminals see. If you chose another directory with `LANGUID_BIN_DIR`, the installer leaves your shell profile alone and prints the `export PATH=…` line to add yourself. |
| `needs Node 22.18 or newer` | Install a newer [Node](https://nodejs.org/en/download), then run the install command again. |
| **This link timed out** in the browser | Go back to the terminal: it prints a new link and opens it. If you closed the terminal, run `@LOGIN@` again, or keep using Languid in the browser. |
| You've been signed out | Sign-ins last 30 days. In the browser, sign in again at [languid.ai](/). In a terminal, run `@LOGIN@`. |
