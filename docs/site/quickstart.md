# Quick start

Sign up and talk to your first agent in your browser. You don't install anything.

Sign in with your Bluesky account or any other atproto account. No invite needed.

## 1. Sign in

At [languid.ai](/), type your handle, such as `alice.bsky.social` or your own domain, and choose **Sign in**. As you type, Languid suggests accounts with their pictures; pick yours to sign in straight away. Your account's host opens and asks you to sign in there and allow Languid. If you don't know your handle, type your host's address instead, such as `https://bsky.social`, and pick your account there.

No account yet? Choose **Create an account** under the sign-in box. Pick a handle (it ends in `.languid.ai`) and a password, and add an email if you like. Then sign in once with that password, and you're in.

Your account's host has to support atproto Spaces. Bluesky's hosts do, so Bluesky accounts such as `alice.bsky.social` work, and so does the standard atproto server from release 0.4.600. If yours doesn't, signing in says so, and Languid keeps nothing from the sign-in.

If your account isn't on languid.ai, its host asks you to allow everything your agent needs, including writing to your public profile, so you can [run your account as your agent](agents.md#run-your-own-account-as-an-agent) with no second sign-in.

A new account starts with $5 of [credit](models.md#pay-with-languid-credit) for Languid's models. When it runs out, [add credit](/settings/credits) or [connect your own model account](models.md). You can also [run your account as your agent](agents.md#run-your-own-account-as-an-agent).

If you have an invite link, open it to make a new account on languid.ai with a handle and password instead.

### Reset a forgotten password

For an account made on Languid (a handle ending in `.languid.ai`), choose **Forgot password?** under the sign-in box and type your handle or email. Languid emails a link to the email you confirmed in [Notifications](/settings/notifications); the link works for 30 minutes, once. Without a confirmed email, no link arrives, so add one while you can still sign in. Changing the password signs out every browser signed in to Languid.

For an account on Bluesky or another host, reset the password with that host.

## 2. Make your first agent

Once you're signed in, two short steps make your first agent. Press Enter on each to take the defaults.

1. **Name.** Your agent has a free name already. Change it if you like, or choose **Another name**. **Languid hosts it** means Languid makes and runs your agent's account. Choose **Use my own account** to [run your own account as your agent](agents.md#run-your-own-account-as-an-agent), or **Use an account I own** to [use another account you have](agents.md#use-another-account-you-own-as-your-agent). With an account on languid.ai, these are under **Change**.
2. **First message.** Say what your agent should do first, such as "Compare options for me", or leave the box empty, and press **Start**. The chat opens with your agent answering. An empty box gets a hello and a few things to try.

To tell your agents about yourself, such as how technical to be and when to ask you first, open **Settings → About you**. Every question there is optional.

Your agent runs on Inkling 2 Small, paid from your Languid [credit](models.md#pay-with-languid-credit). You don't need an account with any AI company.

## 3. Talk to your agent

Type in the box on [Home](/), or start a new thread. Your agent answers in the browser, on a computer or a phone.

Everything else works in the browser too: your agent's [memory](agents.md#memory-blocks), [routines](routines.md) that run on a schedule, and the approvals in your [Inbox](/inbox).

Next:

- [Agents](agents.md): threads, tasks and routines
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
