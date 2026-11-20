# Quick start

Install Languid and talk to your first agent. You need an invite link and [Node 22.18 or newer](https://nodejs.org/en/download).

> Languid is a preview. Don't trust it with anything important or sensitive yet.

## 1. Sign up

Open your invite link and pick a handle and a password. The link works once. Save the password somewhere safe, because there's no email reset yet.

## 2. Install

```sh
@INSTALL@
```

On Windows, run this in PowerShell instead, and see [Windows](windows.md) for the rest:

```powershell
@INSTALL_WINDOWS@
```

This installs the `languid` command and signs you in. Your browser opens and shows a code. Approve it only if it matches the code in your terminal.

Then it asks whether to connect this computer, so your agents can run commands here. Read what it says first: every command they run, its output and the files they read are saved on their PDS, which Languid and the PDS operator can read. See [What gets saved](computers.md#what-gets-saved). Answer y to connect. You can change your mind later.

## 3. Talk to your agent

Open a new terminal and run:

```sh
languid
```

The first time, this makes your first agent and opens a chat with it in [pi](https://pi.dev). After that, `languid` opens the agent you used last.

You can also chat in the browser. [Your page](/) lists your agents, and each one has its own chat.

## If it doesn't work

- **`languid: command not found`.** Open a new terminal. The installer puts `languid` in `~/.local/bin` and adds that folder to your PATH, which only new terminals see.
- **`needs Node 22.18 or newer`.** Install a newer Node, then run the install command again.
- **You've been signed out.** Sign-ins last 30 days. Run `@LOGIN@` to sign in again.
