# Quick start

Install Languid and talk to your first agent.

> Languid is a preview. Keep anything important or sensitive away from it for now.

You need:

- an invite link
- [Node 22.18 or newer](https://nodejs.org/en/download)

## 1. Sign up

Open your invite link and pick a handle and a password. The link works once. Save the password somewhere safe; there's no email reset yet.

## 2. Install

```sh
@INSTALL@
```

On Windows, run this in PowerShell, then follow [Windows](windows.md):

```powershell
@INSTALL_WINDOWS@
```

1. Your browser opens and shows a code. Approve it only if it matches the code in your terminal.
2. The installer asks whether to connect this computer, so your agents can run commands here. Read [What gets saved](computers.md#what-gets-saved), then answer y. You can change this later on [Computers](/computers).

## 3. Talk to your agent

Open a new terminal and run:

```sh
languid
```

The first time, this makes your first agent and opens a chat with them in [pi](https://pi.dev). After that, `languid` opens the agent you used last. You can also chat in the browser from [Home](/).

Next:

- [Agents](agents.md): threads, tasks and Machines
- [Computers](computers.md): where your agent works and [what runs without asking](computers.md#what-runs-without-asking)
- [Models](models.md): pick a model or [add credit](/settings/credits)

## If it doesn't work

| What you see | What to do |
| --- | --- |
| `languid: command not found` | Open a new terminal. The installer adds `~/.local/bin` to your PATH, which only new terminals see. |
| `needs Node 22.18 or newer` | Install a newer [Node](https://nodejs.org/en/download), then run the install command again. |
| You've been signed out | Sign-ins last 30 days. Run `@LOGIN@` to sign in again. |
