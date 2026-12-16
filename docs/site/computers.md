# Computers

Connect your computers so your agents can read files and run commands on them, and choose which commands run without asking you first.

Each connected computer runs the **runner**, a small program Languid installs. The runner connects out to Languid and picks up your agent's commands. The computer needs no open port or public address.

## Who can read what your agents do on a computer

> Languid keeps a copy of everything your agent reads or runs on a computer. Keep passwords, keys and private files out of your agent's reach.

Each thing your agent does on a computer, such as running a command or editing a file, is an **action**. Languid saves every action in your agent's private space. That space also holds your agent's memory and threads. A saved action contains:

- the command and its output. For [interactive Rex jobs](#open-a-job-in-rex), Languid saves the command and job status. The terminal stays on your computer.
- the full contents of each file your agent reads or writes
- each screenshot your agent takes with [desktop control](#let-your-agent-see-the-screen-and-use-apps)

These copies stay after the command finishes. Here is who can read them:

| Who | What they can read |
| --- | --- |
| You and your agent | Everything in the space. Nobody else can join it. |
| Languid, as the host of your agent's account | Everything in the space. It isn't end-to-end encrypted. On a [self-hosted](../self-hosting.md) Languid, whoever runs that server can read it. |
| Your [model provider](models.md) | Whatever your agent sends to the model to answer you, including file contents and command output. |

So if your agent reads a file with a password in it, that password is saved in the space and sent to your model provider. To prevent that:

1. Connect only computers whose files you're willing to share with your agents.
2. Keep secrets in places your agent's file tools skip ([listed below](#files-your-agent-reads-without-asking)), and don't ask your agent to read them.
3. Choose **Deny** when your agent asks to run a command that would print a secret, such as `cat ~/.ssh/id_ed25519`.

### What Languid's error reports contain

When the runner, the snail menu or setup fails, your computer sends Languid the error message, your operating system and the Languid version. These reports never include your commands, files or output.

## Connect this computer

If you answered y when the installer asked to connect this computer, it's already connected. Skip this section.

1. Run:

   ```sh
   languid computer setup
   ```

2. On macOS, Linux and Windows, the runner starts now and at every login. On other systems, start the runner yourself and keep it running in a terminal:

   ```sh
   languid computer run
   ```

The computer appears on [Computers](/computers) within a minute.

### Pause or quit the runner from the snail menu

Setup adds a snail icon to your system's menu:

| System | Where the snail appears | Notes |
| --- | --- | --- |
| Mac | The menu bar. The app is Languid.app in `~/Applications`. | macOS asks for permissions in Languid's name. The menu needs Xcode's command line tools (`xcode-select --install`). Without them, the runner still starts at login, with no menu-bar icon. |
| Linux | The system tray | systemd runs the runner, so it works without a desktop. KDE, XFCE, Cinnamon and Ubuntu show the tray icon. On other GNOME desktops, install the AppIndicator extension first. |
| Windows | The notification area | See [Windows](windows.md). |

The menu has:

- one entry for each Languid account signed in on this computer, with **Pause** or **Resume**, **Open Languid** and **Show Log**
- **Start at Login**, which starts every runner on this computer when you log in
- **Quit Languid**, which stops every runner on this computer until you start it again

## Connect another computer

1. On the other computer, run the install command:

   ```sh
   @INSTALL@
   ```

2. Answer y when it asks to connect the computer.

The computer uses its hostname as its name. To choose another name, add `--name <name>`. Names are private to your account, so two people can each have a computer called `laptop`.

## Connect many computers with one code

A reusable join code connects many computers, such as a fleet of servers, without signing in on each one. You choose how many computers can use it.

1. Make a reusable code on [Computers](/computers), or run:

   ```sh
   languid computer invite --uses 10 --ttl 7d
   ```

   | Option | What it does | Example |
   | --- | --- | --- |
   | `--uses` | How many computers can join with the code | `10`, `unlimited` |
   | `--ttl` | How long the code works, up to 30 days | `15`, `12h`, `7d` |
   | `--label` | A tag added to each computer that joins. Agents can pick computers by tag. | `env=prod` |

2. On each computer, run:

   ```sh
   curl -fsSL @SERVICE@/install | sh -s -- --join <code>
   ```

   To name the computer, add `--name web` after the code. If the name is taken, Languid adds a number (`web-2`). To keep the code out of your shell history, set `LANGUID_JOIN_CODE=<code>` and leave out `--join`.

### Which user the runner runs as on a Linux server

On a Linux server, the runner starts at boot.

| If you run the join command as | The runner runs as |
| --- | --- |
| root | A new `languid` user |
| your own user | Your user, and it keeps running after you log out |

If the runner stops when you log out, ask an administrator to run `sudo loginctl enable-linger <your user>`, then run `languid computer service`.

### Revoke a join code

On [Computers](/computers), choose **Revoke** next to the code, or run `languid computer tokens revoke <id>`. Computers that already joined stay connected.

## Rent a cloud computer from Languid

Languid can run a Linux computer for your agents to work on, when you don't want to connect one of yours.

[Settings → Compute](/settings/compute) lists it as **Languid sandbox**. Its page shows whether you have one, the hours used this month and how much the volume holds.

**Paid plans are paused**, so new cloud computers aren't on sale. A cloud computer you have keeps working. When plans are on sale, you subscribe on [Billing](/billing):

| Item | Price | What you get |
| --- | --- | --- |
| [Cloud computer](#what-the-cloud-computer-includes) | $10 a month | A computer named `languid-cloud`, with 100 running hours a month and a [10 GB volume](#keep-files-on-a-volume) |

The $20 supporter plan includes the cloud computer too.

### What the cloud computer includes

- It appears as `languid-cloud` on [Computers](/computers).
- It starts when your agent sends it a command, and sleeps after 5 minutes with no commands.
- It has Node, Python, git, ripgrep and common build tools installed.
- Files in `/workspace` stay between runs. Files anywhere else are lost when it sleeps.

### Keep files on a volume

- Every cloud computer has a 10 GB volume at `/workspace`, the folder your agent starts in.
- Languid saves the volume every minute while the computer runs, and again when it goes to sleep.
- If you subscribed to a separate volume before December 12, 2026, Languid cancelled it when you had a cloud computer and credited the unused days to your next invoice. A volume on its own keeps working until you cancel it.

### Monthly hours limit

- Each calendar month (UTC) includes 100 hours of running time. Time asleep doesn't count.
- [Settings → Compute](/settings/compute/languid) shows the hours used this month.
- After 100 hours, `languid-cloud` doesn't start again until next month, and your agent's commands to it fail. Files on the volume stay.

### Cancel a cloud subscription

1. On [Billing](/billing), choose **Cancel**. It stays active until the end of the period you paid for. To undo, choose **Keep it**.
2. When the subscription ends, `languid-cloud` stops.
3. Languid keeps the files on its volume for 14 days and then deletes them. Subscribe again within 14 days to get them back.

### Connect your own Modal or Fly.io account

1. Open [Settings → Compute](/settings/compute) and choose **Connect** next to Modal or Fly.io.
2. Paste a token from [Modal](https://modal.com/settings/tokens) (the token ID and secret) or [Fly.io](https://fly.io/user/personal_access_tokens), and choose **Save**.

Languid checks the token with Modal or Fly.io, then stores it encrypted. Pages show only its last four characters. Your agents don't run on your own account yet: the Languid sandbox still runs on Languid's. To delete the token, open its page and choose **Remove token**.

## Choose which computer your agent works on

Your agent works on the computer you start the chat from. To choose another:

- **Terminal:** `languid chat scout.languid.ai --computer laptop`
- **Browser chat:** pick the computer under **Works on**.

Each command runs on exactly one computer. Your agent can also name a computer for each command.

### Give an agent access to a computer

Your agent can only use computers you've given them. A new computer goes to all the agents you already have. To give a computer to an agent you make later, open that agent first. Then open the computer on [Computers](/computers) and turn on the switch next to your agent's name. Or pick the computer in your agent's [Settings → Computers](/agent/settings?tab=computers#computers), or run:

```sh
languid computer attach laptop --agent scout
```

[Settings → Computers](/agent/settings?tab=computers#computers) lists the computers your agent can use.

## Open a job in Rex

Ask your agent to “Start `npm test -- --watch` in Rex on laptop.” [Rex](https://www.superlogical.com/rex/docs/what-is-rex) is a terminal where you can watch jobs and take over interactive ones.

> Anyone with access to your Rex server can see live sessions and type in them. Connect only clients you trust.

1. On the computer that runs the job, [update Languid](commands.md#update-languid). Use the same user account as the runner.
2. On a Mac, [install Rex](https://www.superlogical.com/rex/docs/installation) and its `rex` command. On Linux, use the [Rex installer](https://www.superlogical.com/rex/docs/linux/installation) with `--user`. On systems with systemd, this sets up a personal server that starts at boot.
3. In [Settings → Computers](/computers), select the online computer and choose **Turn on Rex**. Repeat for each computer you want to use.
4. For another computer, [connect your Rex app](https://www.superlogical.com/rex/docs/linux/remote-access) over SSH or Rex’s built-in Tailscale. In Rex for Mac, choose **Add Remote Host…** and enter an address like `ssh://alice@laptop`.
5. Ask for an interactive job in Rex, then review the command. Languid always asks you before starting one, even under **Allow all**.
6. In the browser chat, open the thread’s title menu and choose **Open in Rex**. Choose **Open** beside the job. In [Desktop](desktop.md), choose the terminal icon in the thread header, then choose a job under **Open in Rex**. In [pi](terminal.md), type `/rex` to pick a job.
7. If Rex doesn’t come forward, select the computer and session Languid names in Rex. Desktop shows a **Copy** button beside the session name.

On Mac, Desktop 0.0.12 can switch straight to a job on the same Mac. Rex must be open with **Settings → General → Remote Control** on. This setting lets other Rex clients control the app too. Leave it off to select sessions yourself.

**Interactive** jobs start in Rex. Languid receives the command, the session name and the job status. The runner sends no terminal output or keystrokes to Languid. Your Rex app connects directly to the computer.

**Log only** shows the output of an ordinary [background command](#commands-that-run-longer-than-10-seconds). Opening the log leaves the command running as before. You can’t type into that command.

### If a job is missing

Check that the computer is online and Rex is on. Reopen the thread menu to refresh the list. Older jobs without a link to their thread don’t appear. If Languid loses the connection, check Rex before asking to start the command again.

### Turn off Rex for a computer

In [Computers](/computers), select the computer and choose **Turn off Rex**. Existing sessions stay open. Close them in Rex when you’re done.

From a terminal on that computer, use `languid computer rex status`, `languid computer rex on` or `languid computer rex off`. For multiple accounts, add `--as <handle>`. For a runner you connected with a join code, add `--joined`.

## Let your agent see the screen and use apps

With [Cua Driver](https://cua.ai/docs/cua-driver), a desktop-control program, your agents can take screenshots, list windows, open apps, click, type, press keys and scroll.

1. Install Cua Driver on the computer, and turn off its telemetry:

   ```sh
   CUA_DRIVER_NO_CONNECT=1 /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
   cua-driver telemetry disable
   ```

2. On a Mac, run `cua-driver permissions grant`. Then, in System Settings, switch on **Cua Driver** under **Accessibility** and under **Screen Recording**.
3. Wait up to a minute. The runner finds Cua Driver, and agents using that computer get the desktop tools.

> Languid saves every screenshot ([who can read it](#who-can-read-what-your-agents-do-on-a-computer)). Close anything private before you allow one.

Every desktop action asks you first, screenshots included, even under [Auto](#let-a-model-approve-safe-actions-auto).

- Agents never control password managers, Keychain Access, System Settings, Cua Driver or Languid, including a browser window showing Languid.
- With desktop control, agents can look at a terminal but can’t open one or type in one. Commands go through `bash` and [its rules](#choose-what-runs-without-asking). [Interactive Rex jobs](#open-a-job-in-rex) always need your approval.
- To limit agents to a few apps, list them in `~/.languid/desktop-apps` on that computer, one app name or bundle ID per line.

## Choose what runs without asking

Say your agent wants to run `npm test`. Before your agent runs a command (`bash`), edits a file (`edit`) or writes a file (`write`), Languid asks you. The question appears in [pi](terminal.md) (Languid's terminal chat), the browser chat, your [Inbox](/inbox) or [Discord](discord.md). Your answers:

| Answer | What happens |
| --- | --- |
| **Allow** | This one action runs. |
| **Always allow** | The action runs, and Languid saves a rule so actions like it stop asking. The rule is as narrow as possible: its program and up to two subcommand words, such as `languid feedback reply`. Allowing `git status` still leaves `git push` asking. Commands that delete files or rewrite history, such as `rm` or `git push`, offer no Always allow. |
| **Deny** | The action doesn't run. Your agent sees that you said no. |

### Files your agent reads without asking

Your agent reads files without asking. Your agent's file tools skip files that hold keys and sign-ins: SSH keys, cloud and CLI tokens, browser profiles, `.env` files and Languid's own sign-in. The file tools also don't search your whole home folder. To read those files, your agent has to run a command with `bash`, which asks you.

### Change the rules

Rules apply to one agent on one computer. Change them in [Settings → Computers → What runs without asking](/agent/settings?tab=computers). Each change saves as you make it:

- Set `bash`, `edit` and `write` each to **Ask me first**, **Always allow** or **Never allow**.
- **Commands that run without asking**: one command per line, matched by its first words. `git status` covers `git status -s`, but `git push` needs its own line. A chain like `npm test && npm run build` runs without asking only if every part is listed. Commands with `$( )`, backticks, `<` or `>` always ask. Quoted text is an argument, so `languid feedback reply x "text (with parentheses)"` still matches `languid feedback reply`. Allowing a program allows everything it can do.
- **Commands it may never run**: these never run, and you aren't asked. This holds even under **Allow all**. Each line matches the command as typed: commands inside a script aren't checked.

A never rule beats an always rule. Anything no rule covers asks. Reading files never asks.

> A command rule guards against slips. Allowing a program allows everything that program can do (`find` can delete files). A deny rule matches only the command as typed, so commands inside a script aren't checked.

### Approve everything for a while (Allow all)

**Allow all** runs ordinary commands without asking. **Commands it may never run** stay blocked. [Interactive Rex jobs](#open-a-job-in-rex) still ask. Turn it on in one of these ways:

| Where | How | How long it lasts |
| --- | --- | --- |
| Browser chat | **Permissions** → **Allow all** | Until you change it. Saved on your agent, so pi follows it too. |
| pi | `/permissions allow` | Same setting as the browser chat |
| `languid run` | `--yes` (`--languid-yes` for pi). Outside services that need your OK still don't run | That run only |

## Let a model approve safe actions (Auto)

With **Auto**, a small AI model checks each action before it runs. When the action can be undone and matches what you asked for, it runs without asking you. Everything else asks you as usual.

Auto is the default while you have credit, since each check uses credit. Without credit, your agent asks first until you add some on [Billing](/billing). A mode you choose stays until you change it.

- **Browser chat:** choose **Auto** under **Permissions**.
- **pi:** type `/auto`. The status line says **auto** while it's on, and `/auto off` goes back to asking first.
- **One `languid run` command:** add `--auto`. Actions Auto doesn't approve wait in your [Inbox](/inbox).

When you've allowed the same kind of action three times in the last 30 days, its approval puts **Always allow** first, tagged with how many times.

Languid saves the setting on your agent, so pi and the browser chat follow the same one. Your rules still come first. An action they allow runs, and an action they block doesn't run.

### Actions Auto never approves

These always ask you, and Auto never sends them to the checking model:

- spending money, posting, deleting, and messaging anyone (email, DMs, Discord, Bluesky)
- pushes, deploys, and anything touching secrets, keys or credentials
- network requests (`curl`, `wget`, `git clone` and the like), since a request can carry your files out
- commands whose program can't be read plainly (`$( )`, backticks, inline code like `python3 -c`, a program named by a full path such as `/bin/rm`, or a variable)
- installs (`npm install`, `pip install`, `npx`) and scripts piped into a shell or interpreter (`cat x | python3`)
- changes to startup files, login items, scheduled jobs and git hooks
- actions too long to read in full
- data your agent's scripts save to your account, sharing error reports, and any tool Auto doesn't recognize
- every [desktop action](#let-your-agent-see-the-screen-and-use-apps) and [interactive Rex job](#open-a-job-in-rex)

### What Auto sends to the checking model

For each action it checks, Auto sends only:

- the tool your agent wants to use, such as `bash`, and exactly what it would run or change (up to 8,000 characters)
- your latest message in the thread, and up to two messages before it

Scripts in your project, such as `python3 test.py`, `bash build.sh` or `./gradlew build`, go to the checking model like `npm test` does.

The checking model is Jev, TypeSafe's decision model, reached through OpenRouter. Jev gives the chance that each answer is yes. The action runs only if both answers are a clear yes, within 5 seconds. An `edit` only needs the second answer, since the reverse edit undoes it. Otherwise, or if anything goes wrong, Languid asks you.

### What Auto costs

About 2 cents per 1,000 checks: OpenRouter's price plus Languid's 5%. Languid takes it from your [credit](/settings/credits), even when your agent's model runs on your own API key. With no credit left, Auto stops checking, and every action asks you.

## Run MCP servers on a computer

A computer can also run MCP servers for your agents, such as a filesystem or local database server. See [Servers on your computer](tools.md#servers-on-your-computer).

## Commands that run longer than 10 seconds

A command still running after 10 seconds moves to the background, such as a long `npm run build`. Your agent gets the output so far and carries on. Your agent sees the result on a later turn. Background commands keep running if the runner restarts.

Your agent can also look over finished background commands without a message from you. Turn that on in [Settings → Background jobs](/agent/settings?tab=threads#jobs).

## List or remove computers

To list your computers and whether each is connected, open [Computers](/computers) or run:

```sh
languid computer list
```

```
laptop           up    last seen 2026-11-17T07:58:51.065Z
desktop          up    last seen 2026-11-17T07:58:42.245Z
```

To remove a computer, choose **Remove** on [Computers](/computers), or run:

```sh
languid computer remove laptop
```

Removing a computer revokes its runner, and the runner stops. Languid also deletes the computer's rules.
