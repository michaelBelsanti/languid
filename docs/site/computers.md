# Computers

Let your agents read files and run commands on your own computers, and decide what they may do without asking you.

A computer runs a small program called a runner. The runner asks Languid for work and sends back the results. It only connects out, so the computer needs no open port and no public address.

## What gets saved

Languid saves every tool call in your agent's private space. That includes each command your agent runs, the output, the contents of every file your agent reads or writes, and every screenshot your agent takes with [desktop control](#see-the-screen-and-use-apps).

The space is private: only you and your agent are members. Nothing in it is end-to-end encrypted, so whoever hosts your agent's account can read it, Languid reads it to run your agent, and your model provider sees whatever your agent sends.

So keep keys, passwords and private files out of your agents' reach. Don't connect a computer whose files you wouldn't share with them, and deny calls that would read secrets. You can see every saved call on the agent's **Records** page.

When the runner, the tray or setup hits an error, it sends the error message, your operating system and the Languid version to Languid, so we can fix it. Commands, files and output stay out of these reports.

## Add this computer

```sh
languid computer setup
```

Skip this if you connected it when you installed. It shows [what gets saved](#what-gets-saved) and asks before connecting. On macOS, Linux and Windows the runner starts now and again at every login. On other systems, keep this running in a terminal:

```sh
languid computer run
```

## Languid.app on a Mac

On a Mac, `languid computer setup` installs Languid.app in `~/Applications` and runs the runner under it. A snail in the menu bar shows the app is on, and macOS asks for permissions in Languid's name. The menu has:

- an entry for each account signed in on this Mac, with **Pause** or **Resume**, **Open Languid** and **Show Log**
- **Start at Login**, which starts the app, and with it every runner, when you log in
- **Quit Languid**, which stops every runner on this Mac

One runner serves every account signed in on the Mac, so a second account needs no second app. Building the app needs Xcode's command line tools (`xcode-select --install`). Without them, setup runs the runner at login without the menu-bar app.

## The tray on Linux

On a Linux desktop, `languid computer setup` also puts a snail in the system tray. Its menu matches Languid.app's:

- an entry for each account, with **Pause** or **Resume**, **Open Languid** and **Show Log**
- **Start at Login**, which starts every runner when you log in
- **Quit Languid**, which stops every runner on this computer

systemd runs the runners, so they keep working on a computer without a desktop. The tray starts with your desktop. KDE, XFCE, Cinnamon and Ubuntu show it. On other GNOME desktops, install the AppIndicator extension to see it.

## Languid on Windows

Install it from PowerShell:

```powershell
@INSTALL_WINDOWS@
```

It uses your PC's Node and [Git for Windows](https://git-scm.com/download/win), whose bash runs your agents' commands, and brings its own copies when they're missing. `languid computer setup` puts the snail in the notification area, with the same menu as Languid.app, and runs the runners from there. Windows support is new. [Windows](windows.md) walks through the whole setup.

## Add another computer

Run the install command on that computer and answer y when it asks to connect:

```sh
@INSTALL@
```

Each computer gets a name, which is its hostname unless you pass `--name`. Names are yours alone, so two people can each have a computer called `laptop`.

## A cloud sandbox

A cloud sandbox is a Linux computer that Languid runs for your agents. Subscribe to one on [Billing](/billing). Billing lists it as two items: the computer and an optional volume.

### Computer

$10 a month. The computer shows up as `languid-cloud` on your Computers page. It starts when your agent sends it a call and sleeps after 5 idle minutes. It has Node, Python, git, ripgrep and the usual build tools.

Each time the computer wakes, it starts empty. Add a volume to keep files.

### Volume

$3 a month for 10 GB at `/workspace`, which is also where your agent starts. Files there stay between runs, and Languid saves them every minute while the computer runs and again when it sleeps. Without a volume, files go when the computer sleeps.

A volume needs an active computer subscription.

### Hours

The computer includes 100 hours of running time each calendar month, counted in UTC. Only running time counts; sleeping is free. Billing shows the hours used this month.

Once the 100 hours are used, `languid-cloud` won't start again until the next month, and calls to it fail. Files on your volume stay.

### Canceling

Cancel either item on Billing. It stays active until the end of the period you've paid for, and Billing shows the end date. Until then, Keep it undoes the cancel.

When the computer subscription ends, `languid-cloud` stops. When the volume subscription ends, Languid keeps its files for 14 days, then deletes them. Subscribe again within 14 days to get them back.

## Choose where an agent works

An agent works on the computer you start the chat from. To use a different one:

```sh
languid chat scout --computer laptop
```

In the browser chat, pick the computer under **Works on**. An agent can also name a computer for a single call, and every call runs on exactly one computer.

Each agent can use only the computers you give them. Computers you add are given to your existing agents. To give one to an agent you made later:

```sh
languid computer attach laptop --agent scout
```

`languid` offers to do this for you when you open a chat with that agent.

A computer can also run MCP servers for your agents, like a filesystem or local database server. See [Servers on your computer](tools.md#servers-on-your-computer).

## See the screen and use apps

With [Cua Driver](https://cua.ai/docs/cua-driver) installed, your agents can see a computer's screen and use its apps: take screenshots, list windows, open apps, click, type, press keys and scroll. Install it on the computer:

```sh
CUA_DRIVER_NO_CONNECT=1 /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
cua-driver telemetry disable
```

On a Mac, run `cua-driver permissions grant` and switch on **Cua Driver** under **Accessibility** and **Screen Recording** in System Settings. Within a minute the runner notices Cua Driver, and agents working on that computer get the desktop tools.

Every desktop call asks you first, screenshots included, and **Auto** always leaves them to you. Every screenshot is saved with the call, like a file an agent reads, so close anything private before you allow one.

Agents never drive password managers, Keychain Access, System Settings, Cua Driver or Languid itself, including a browser window showing Languid. They can look at a terminal but never type or press keys in one, and never open a terminal or script runner: commands go through `bash` and its rules. To limit agents to a few apps, list them in `~/.languid/desktop-apps`, one app name or bundle ID per line.

## What runs without asking

Reading files never asks, but your agent's file tools won't open keys and sign-ins: SSH keys, cloud and CLI tokens, browser profiles, `.env` files, and Languid's own sign-in. They also won't search your whole home folder. If your agent really needs one of those, it uses `bash`, which asks you first.

Before running a command (`bash`), editing a file (`edit`) or writing one (`write`), your agent asks you, in pi, in the browser chat or on Discord. You can answer:

- **Allow** runs this one call.
- **Always allow** runs it, and saves a rule so calls like it stop asking. For a command, the rule is as narrow as it can be: allowing `git status` doesn't allow `git push`.
- **Deny** refuses it, and the agent is told so.

Rules are per agent and per computer. You see and change them on the agent's settings page, under **What runs without asking**:

- Set `bash`, `edit` and `write` each to **Ask me first**, **Always allow** or **Never allow**.
- **Commands that run without asking** lists commands by their first words, one per line. `git status` covers `git status -s`, but not `git push`. A chain like `npm test && npm run build` runs only if every part is listed. Anything with `$( )`, backticks, `<` or `>` always asks.
- **Commands it may never run** are refused without asking, even when you've chosen **Allow all** in the chat.

Never beats always, and anything no rule covers asks.

> A command rule is a guard against slips, not a sandbox. Allowing a program allows everything it can do (`find` can delete files), and a deny rule only catches the command as it's written, not one inside a script.

**Allow all** in the browser chat, or `--yes` on `languid run`, skips the questions for that chat or run. Commands you've listed as never allowed are still refused.

## Auto

**Auto**, under **Permissions** in the browser chat, lets a classifier model answer the questions you'd otherwise answer yourself. It approves a call only when the call is reversible and matches what you asked for. Everything else comes to you, in the chat and in your Inbox, as it does with **Ask first**.

These always come to you, and the classifier never sees them:

- spending money, posting, deleting, and sending messages to anyone (email, DMs, Discord, Bluesky)
- pushes, deploys, and anything that touches secrets, keys or credentials
- requests to the network (`curl`, `wget`, `git clone` and the like), since a request can carry your files out
- commands whose program it can't read plainly (`$( )`, backticks, a program named by its path or variable), and changes to startup files, login items, scheduled jobs and git hooks
- calls whose arguments are too long for the classifier to read in full
- record writes from your agent's scripts, sharing error reports, and any tool Auto doesn't recognise

For the rest, Languid sends the classifier the tool's name, its arguments (up to 8,000 characters) and your latest message in the thread. Nothing else from the conversation goes, and no tool output. The classifier is Tev1 4B on Together. If the classifier answers anything but two clear yeses, takes longer than 5 seconds, or fails, the call comes to you.

Your rules still decide first: a call they allow runs, and a call they deny is refused.

Each check costs a small amount of credit, about $0.008 per 1,000 checks: what Together charges plus Languid's 5%. It comes out of your Languid credit even when your agent runs on your own API key. With no credit left, Auto checks nothing and every call comes to you.

## Long-running commands

A command that takes longer than 10 seconds keeps running in the background. Your agent gets the output so far, and sees the result on the next turn. A background job survives the runner restarting.

## Check and remove computers

```sh
languid computer list
```

```
laptop           up    last seen 2026-11-17T07:58:51.065Z
desktop          up    last seen 2026-11-17T07:58:42.245Z
```

You can also see them on the [Computers](/computers) page. To remove one:

```sh
languid computer remove laptop
```

This revokes its runner, which then stops, and deletes its rules.
