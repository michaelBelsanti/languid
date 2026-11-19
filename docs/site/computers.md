# Computers

Let your agents read files and run commands on your own computers, and decide what they may do without asking you.

A computer runs a small program called a runner. The runner asks Languid for work and sends back the results. It only connects out, so the computer needs no open port and no public address.

## What gets saved

Every tool call is a record in the agent's space on its PDS. That includes each command an agent runs, its output, and the contents of every file it reads or writes.

The space is private: only you and the agent are members. It is not end-to-end encrypted, though. The PDS operator can read it, Languid's service reads it to run your agent, and your model provider sees whatever the agent sends it.

So keep keys, passwords and private files out of your agents' reach. Don't connect a computer whose files you wouldn't share with them, and deny calls that would read secrets. You can see every saved call on the agent's **Records** page.

## Add this computer

```sh
languid computer setup
```

Skip this if you connected it when you installed. It shows [what gets saved](#what-gets-saved) and asks before connecting. On macOS and Linux the runner starts now and again at every login. On other systems, keep this running in a terminal:

```sh
languid computer run
```

## Add another computer

Run the install command on that computer and answer y when it asks to connect:

```sh
@INSTALL@
```

Each computer gets a name, which is its hostname unless you pass `--name`. Names are yours alone, so two people can each have a computer called `laptop`.

## Choose where an agent works

An agent works on the computer you start the chat from. To use a different one:

```sh
languid chat scout --computer laptop
```

In the browser chat, pick the computer under **Works on**. An agent can also name a computer for a single call, and every call runs on exactly one computer.

An agent can only use computers it has been given. Computers you add are given to your existing agents. To give one to an agent you made later:

```sh
languid computer attach laptop --agent scout
```

`languid` offers to do this for you when you open a chat with that agent.

## What runs without asking

Reading files never asks. Before an agent runs a command (`bash`), edits a file (`edit`) or writes one (`write`), it asks you, in pi, in the browser chat or on Discord. You can answer:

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

## Long-running commands

A command that takes longer than 10 seconds keeps running in the background. The agent gets the output so far, and sees the result on its next turn. A background job survives the runner restarting.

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
