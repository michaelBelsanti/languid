# Computers

Connect your computers so your agents can read files and run commands there, and choose what runs without asking you.

Each computer runs a runner, a small program that only connects out to Languid, so the computer needs no open port or public address.

## What gets saved

Your agent's private space, shared only with you, saves every tool call:

- each command and its output
- the contents of every file your agent reads or writes
- every screenshot from [desktop control](#see-the-screen-and-use-apps)

The space is not end-to-end encrypted. The server operator and Languid can read it, and your model provider sees whatever your agent sends.

- Keep keys, passwords and private files out of your agents' reach.
- Connect only computers whose files you'd share with your agents.
- Deny calls that would read secrets.

When the runner, tray or setup hits an error, Languid gets the error message, your operating system and the Languid version. Commands, files and output stay out of these reports.

## Add this computer

```sh
languid computer setup
```

Skip this if you connected when you installed. On macOS, Linux and Windows, the runner starts now and at every login. Elsewhere, keep this running in a terminal:

```sh
languid computer run
```

### The snail menu

Setup adds a snail menu:

| System | Where | Notes |
| --- | --- | --- |
| Mac | menu bar (Languid.app in `~/Applications`) | macOS asks for permissions in Languid's name. Needs Xcode's command line tools (`xcode-select --install`); without them, the runner still starts at login, with no menu-bar app. |
| Linux | system tray | systemd runs the runners, so they work without a desktop. KDE, XFCE, Cinnamon and Ubuntu show the tray; on other GNOME desktops, install the AppIndicator extension. |
| Windows | notification area | See [Windows](windows.md). |

The menu has:

- an entry for each account signed in on this computer, with **Pause** or **Resume**, **Open Languid** and **Show Log**
- **Start at Login**, which starts every runner when you log in
- **Quit Languid**, which stops every runner on this computer

## Add another computer

Run the install command on that computer and answer y when it asks to connect:

```sh
@INSTALL@
```

The computer takes its hostname as its name; pass `--name` to choose another. Names are yours alone, so two people can each have a `laptop`.

## Add many computers

One reusable code joins as many computers as you like, such as a set of servers.

1. Make a reusable code on [Computers](/computers), or run:

   ```sh
   languid computer invite --uses 10 --ttl 7d
   ```

2. Run this on each computer:

   ```sh
   curl -fsSL @SERVICE@/install | sh -s -- --join <code>
   ```

| Option | What it does | Example |
| --- | --- | --- |
| `--uses` | How many computers may join | `10`, `unlimited` |
| `--ttl` | How long the code works, up to 30 days | `15`, `12h`, `7d` |
| `--label` | Tags each computer; agents can pick by tag | `env=prod` |

### On a Linux server

The runner starts at boot.

| You run it as | The runner runs as |
| --- | --- |
| root | a new `languid` user |
| yourself | you, even after you log out |

If the runner stops when you log out, ask an administrator to run `sudo loginctl enable-linger <you>`, then run `languid computer service`.

### Revoke a code

Choose **Revoke** next to the code on [Computers](/computers), or run `languid computer tokens revoke <id>`. Computers that already joined keep working.

> Add `--name web` after the code to name the computer; a taken name gets a number (`web-2`). Set `LANGUID_JOIN_CODE` instead of `--join` to keep the code out of your shell history.

## A cloud sandbox

A Linux computer Languid runs for your agents. Subscribe on [Billing](/billing), which lists two items:

| Item | Price | What you get |
| --- | --- | --- |
| [Computer](#computer) | $10 a month | `languid-cloud`, with 100 hours a month |
| [Volume](#volume) | $3 a month | 10 GB of files kept at `/workspace` |

### Computer

- Shows up as `languid-cloud` on [Computers](/computers).
- Starts when your agent sends it a call, and sleeps after 5 idle minutes.
- Has Node, Python, git, ripgrep and the usual build tools.
- Starts empty each time it wakes. Add a volume to keep files.

### Volume

- 10 GB at `/workspace`, where your agent starts.
- Saved every minute while the computer runs, and again when it sleeps.
- Needs an active computer subscription.

### Hours

- 100 hours of running time each calendar month (UTC). Sleeping is free.
- [Billing](/billing) shows the hours used this month.
- After 100 hours, `languid-cloud` won't start until next month and calls to it fail. Volume files stay.

### Canceling

1. Choose **Cancel** on the item in [Billing](/billing). The item stays active until the end of the paid period; **Keep it** undoes the cancel.
2. When the computer subscription ends, `languid-cloud` stops.
3. When the volume subscription ends, Languid keeps the files for 14 days, then deletes them. Subscribe again within 14 days to get them back.

## Choose where your agent works

Your agent works on the computer you start the chat from. To pick another:

- **Terminal:** `languid chat scout --computer laptop`
- **Browser chat:** pick the computer under **Works on**.

Each call runs on exactly one computer, and your agent can name one per call.

Your agent can only use computers given to them. New computers go to all your existing agents. For an agent made later, tick the agent under **Works for** on [Computers](/computers), or run:

```sh
languid computer attach laptop --agent scout
```

[Settings → Computers](/agent/settings?tab=computers#computers) lists your agent's computers.

## See the screen and use apps

With [Cua Driver](https://cua.ai/docs/cua-driver), your agents can take screenshots, list windows, open apps, click, type, press keys and scroll.

1. Install it on the computer:

   ```sh
   CUA_DRIVER_NO_CONNECT=1 /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
   cua-driver telemetry disable
   ```

2. On a Mac, run `cua-driver permissions grant`, then switch on **Cua Driver** under **Accessibility** and **Screen Recording** in System Settings.
3. Within a minute, the runner finds Cua Driver and agents on that computer get the desktop tools.

Every desktop call asks you first, screenshots included, and [Auto](#auto) always leaves them to you. Screenshots are saved with the call, so close anything private before you allow one.

- Agents never drive password managers, Keychain Access, System Settings, Cua Driver or Languid, including a browser window showing Languid.
- Agents can look at a terminal, but never type or press keys in one, or open a terminal or script runner. Commands go through `bash` and [its rules](#what-runs-without-asking).
- To limit agents to a few apps, list them in `~/.languid/desktop-apps`, one app name or bundle ID per line.

## What runs without asking

Reading files never asks. Your agent's file tools skip keys and sign-ins (SSH keys, cloud and CLI tokens, browser profiles, `.env` files, Languid's own sign-in) and won't search your whole home folder. Reading those takes `bash`, which asks.

Before your agent runs a command (`bash`), edits a file (`edit`) or writes one (`write`), you get asked in pi, the browser chat, your [Inbox](/inbox) or [Discord](discord.md). Answer:

| Answer | What happens |
| --- | --- |
| **Allow** | Runs this one call. |
| **Always allow** | Runs it and saves a rule, as narrow as possible, so calls like it stop asking. Allowing `git status` leaves `git push` asking. |
| **Deny** | Refuses it, and your agent is told. |

### Change the rules

Rules are per agent and per computer, in [Settings → What runs without asking](/agent/settings?tab=computers#rules):

- Set `bash`, `edit` and `write` each to **Ask me first**, **Always allow** or **Never allow**.
- **Commands that run without asking**: one per line, matched by first words. `git status` covers `git status -s`; `git push` needs its own line. A chain like `npm test && npm run build` runs only if every part is listed. `$( )`, backticks, `<` and `>` always ask.
- **Commands it may never run**: refused without asking, even under **Allow all**.

Never beats always, and anything no rule covers asks.

> A command rule guards against slips. Allowing a program allows everything that program can do (`find` can delete files), and a deny rule matches only the command as typed, so commands inside a script go unchecked.

### Skip the questions

**Allow all** under **Permissions** in the browser chat, `/permissions allow` in pi, or `--yes` on `languid run`, skips the questions. **Permissions** in the chat and `/permissions` in pi set the same thing, saved on your agent; `--yes` (and `--languid-yes` for pi) is for that run only. **Commands it may never run** are still refused.

## Auto

Choose **Auto** under **Permissions** in the browser chat, or type `/auto` in pi, and a classifier model approves calls that are reversible and match what you asked for. Everything else comes to you: in pi as the usual question, in the browser chat, and in your [Inbox](/inbox). It's saved on your agent, so pi and the browser follow the same setting; the status line in pi says **auto** while it's on, and `/auto off` goes back to asking first. For one headless run, use `languid run --auto`: what Auto doesn't approve waits in your Inbox.

Your rules decide first: a call they allow runs, and a call they deny is refused.

### Always yours to answer

The classifier never sees these:

- spending money, posting, deleting, and messaging anyone (email, DMs, Discord, Bluesky)
- pushes, deploys, and anything touching secrets, keys or credentials
- network requests (`curl`, `wget`, `git clone` and the like), since a request can carry your files out
- commands whose program can't be read plainly (`$( )`, backticks, a program named by its path or a variable)
- changes to startup files, login items, scheduled jobs and git hooks
- calls with arguments too long to read in full
- writes from your agent's scripts, sharing error reports, and any tool Auto doesn't recognise
- every [desktop call](#see-the-screen-and-use-apps)

### What the classifier sees

- the tool's name and its arguments (up to 8,000 characters)
- your latest message in the thread

Nothing else goes. The classifier is Tev1 4B on Together. Anything short of two clear yeses, a reply slower than 5 seconds, or an error sends the call to you.

### Cost

About $0.008 per 1,000 checks (what Together charges plus Languid's 5%), taken from your [credit](/settings/credits) even when your agent runs on your own API key. With no credit left, Auto checks nothing and every call comes to you.

## MCP servers

A computer can also run MCP servers for your agents, like a filesystem or local database server. See [Servers on your computer](tools.md#servers-on-your-computer).

## Long-running commands

A command still running after 10 seconds moves to the background. Your agent gets the output so far and sees the result on the next turn. Background jobs survive a runner restart. To have your agent look over finished jobs, turn that on in [Settings → Background jobs](/agent/settings?tab=threads#jobs).

## Check and remove computers

```sh
languid computer list
```

```
laptop           up    last seen 2026-11-17T07:58:51.065Z
desktop          up    last seen 2026-11-17T07:58:42.245Z
```

[Computers](/computers) shows the same list. To remove one, choose **Remove** there, or run:

```sh
languid computer remove laptop
```

Removing revokes the computer's runner, which then stops, and deletes its rules.
