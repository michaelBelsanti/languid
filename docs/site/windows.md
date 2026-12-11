# Windows

Set up Languid on a Windows PC: make your account, install the `languid` command and the tray, and connect this computer to your agents.

You need this page only to let your agent work on your PC, or to chat from PowerShell. To talk to your agent in the browser, with nothing to install, see the [Quick start](quickstart.md).

> Windows support is new and lightly tested. If something doesn’t work, tell us on [Discord](https://discord.gg/w9vX8B8Qs9).

You need:

- Windows 10 or later

The installer brings Node and Git Bash if your PC lacks them.

## 1. Make your account

1. Go to [languid.ai](/) and choose **Create an account**.
2. Pick a handle and a password, then choose **Create account**.
3. Sign in with the same password.

Save the password somewhere safe. To reset it by email later, add an email in Notifications.

Already have a Bluesky or other atproto account? Sign in with that account and skip these steps.

## 2. Install the CLI

Open PowerShell (no administrator rights needed) and run:

```powershell
@INSTALL_WINDOWS@
```

The installer:

- uses your PC's Node 22.18 or newer and [Git for Windows](https://git-scm.com/download/win), whose bash runs your agents' commands. If either is missing, it puts a copy in `%USERPROFILE%\.languid`
- puts the code in `%USERPROFILE%\.languid\app` and the `languid` command in `%USERPROFILE%\.local\bin`, and adds that folder to your PATH
- signs you in: your browser shows a code, and you approve only if it matches the code in PowerShell

To update later, run the same command or `languid update`.

## 3. Connect this computer

After sign-in, the installer shows **What your agents run is saved** and asks `Connect this computer? [y/N]`.

> Connecting lets your agents run commands and read files on this PC. Languid keeps a copy of everything they read or run. Read [who can read that copy](computers.md#who-can-read-what-your-agents-do-on-a-computer) first.

Answer y to connect. Setup then:

- puts a snail in the notification area (look under the ^)
- starts the runner, the small program that picks up your agents' commands on this PC
- starts the tray at every login, with no window of its own

To connect later, run:

```powershell
languid computer setup
```

If you don't have an agent yet, setup offers to make one first. A computer runs tools for your agents, so it needs an agent to work for.

The snail's menu has:

- an entry for your account, with **Pause** or **Resume**, **Open Languid** and **Show Log**
- **Start at Login**
- **Quit Languid**, which stops the runner until the tray starts again

Next, see [Computers](computers.md) to choose where your agent works and [what runs without asking](computers.md#choose-what-runs-without-asking). This computer appears on [Computers](/computers).

## 4. Talk to your agent

Open a new PowerShell window and run:

```powershell
languid
```

The first time, this makes your first agent and opens a chat with them. You can also chat in the browser from [Home](/). [Agents](agents.md) covers the rest.

## 5. Use your agents from Claude Code and other MCP clients

Add Languid to Claude Code:

```powershell
claude mcp add --transport http languid @SERVICE@/mcp
```

Then type `/mcp` in Claude Code and pick `languid` to sign in. Any [MCP](https://modelcontextprotocol.io) client works with `@SERVICE@/mcp`. [Languid MCP](mcp.md) covers Claude, ChatGPT and the tools.

A script can skip the browser with an API key from [Settings → API keys](/settings/api-keys):

```powershell
$token = 'paste-your-api-key-here'
Invoke-RestMethod @SERVICE@/mcp -Method Post -Headers @{ Authorization = "Bearer $token" } -ContentType 'application/json' -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

> Anyone with that key can do anything you can. Keep it out of shared files.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| `languid` isn't recognized | Open a new PowerShell window. Only new windows see the PATH change. |
| `couldn't replace ... because a program still has files in it open` | Close any `languid` chats in other windows, then run the install command again. |
| `could not reach nodejs.org` or `could not reach GitHub` | Install [Node](https://nodejs.org/en/download) or [Git for Windows](https://git-scm.com/download/win) yourself, open a new window, and run the install command again. |
| `Your agents run commands in bash` | Install [Git for Windows](https://git-scm.com/download/win), then run `languid computer setup` again. |
| `another installer is running` | Wait for the other install to finish. If none is running, delete the lock file the message names and try again. |
| No snail in the notification area | Look under the ^ first: Windows hides new icons there. If it isn't there, run `languid computer tray`. The tray's own log, `%LOCALAPPDATA%\Languid\Logs\tray.log`, says whether it started and why it stopped. |
| `runner started but not connected yet` | Wait a minute and check [Computers](/computers): the first start can be slow while Windows scans the new files. If it stays offline, run `languid report "runner won't connect" --logs`. |
| The browser says **This link timed out** | Go back to PowerShell: it prints a new link and opens it in your browser. If you closed PowerShell, run `@LOGIN@` again. You can keep using Languid in the browser meanwhile. |
| No browser opens to sign in | Copy the link PowerShell prints into your browser's address bar. |
| You've been signed out | Sign-ins last 30 days. Run `@LOGIN@` to sign in again. |
| Something else failed | The installer sends Languid the failed step and the error, then asks whether to send its output too. Later, run `languid report "what happened"` to tell Languid more, with your logs if you say yes. |
