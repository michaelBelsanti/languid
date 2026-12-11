# Routines

A routine sends your agent a message on a schedule, when something changes, or when another service sends a request to its link. For example: every day at 8:00, "Summarize what changed in my notes since yesterday." Your agent answers in a new thread. Each run costs the same as a chat of that length.

[Routines](/agent/routines) lists your agent's routines. Open a routine to see the routine's settings, **Delete**, and recent runs, each linked to a thread.

## Add a routine

Choose **New routine** on [Routines](/agent/routines) and fill in:

- **Name:** what you call it.
- **When:** see [When a routine runs](#when-a-routine-runs).
- **Message:** what your agent gets at the start of each run, such as "Summarize what changed in my notes since yesterday."
- **Model:** optional. Your agent's model is the default.
- **On:** the switch beside **New routine**. Leave it on to start right away.

Then choose **Add routine**.

## When a routine runs

- **Schedule:** once, or every so many minutes, hours, days or weeks, at a time and from a date in your time zone.
- **Change:** a new item your agent can read arrives, such as a new [eval](evals.md) saved or an eval run finished.
- **Link:** another service, such as GitHub or a script of yours, sends a request to the routine's own link. See [Start a routine from a link](#start-a-routine-from-a-link).

Each routine runs at most 50 times a day by default. Your agent can change this limit when they set one up.

## Pause a routine

Each row on [Routines](/agent/routines) has an on/off switch at its end. Turn it off to pause the routine.

- A routine that's off doesn't run. Runs it had waiting don't start.
- When you turn it back on, it runs at its next usual time. It doesn't make up the runs it missed.

## Start a routine from a link

> Anyone with the link can start the routine. Keep it private, like a password.

Pick **Link** under **When**. After **Add routine**, the routine's page shows its link with **Copy**. **New link** makes a new link, and the old one stops working.

Each request to the link starts one run. Your agent gets the routine's message, then the request's body (32 KB at most), marked as coming from outside. Your agent follows the routine's message, and treats the body as data.

Try it from a terminal, with your link in place of the example:

```sh
curl -X POST https://languid.ai/hooks/your-link \
  -H 'content-type: application/json' \
  -d '{"note": "The deploy finished"}'
```

The link answers `202` once the run is queued. The link answers `404` when the routine is off, deleted or has a new link. The link answers `429` when the routine has used its daily limit.

**From GitHub:**

1. In your repository, open **Settings → Webhooks → Add webhook**.
2. Paste the link as the **Payload URL** and choose `application/json`.
3. Pick the events, such as pushes or new issues.
4. In the routine's message, say what your agent should do with each one, like "Read the new issue and tell me if it needs me today."

### Repeated requests

GitHub gives each delivery its own ID. A delivery GitHub sends again doesn't start a second run. Without such an ID, two requests with the same body within 10 minutes start one run.

## Ask your agent to set up a routine

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent shows the routine as a card. Nothing runs until you approve it.

Your agent also asks before changing or deleting a routine. [Routines](/agent/routines) marks the routines your agent set up.

## Routines your agent suggests

Say "keep an eye on my GitHub issues", and your agent may answer with a **Suggested routine** card. Your agent suggests one when:

- you repeat a kind of work
- you say "every", "each morning" or "keep an eye on"
- you finish a one-off task that would plainly repeat

The card shows what the routine does, when it runs in your time zone, and the model. It also shows an estimated cost per run, and per month for a schedule. Models on your own account show no cost.

| Button | Does |
|---|---|
| **Set up** | makes the routine |
| **Edit** | change the name, what it does (the message) and when, then **Set up** |
| **Not now** | skips it, with no more suggestions in that thread |

Once set up, the card becomes one line: the next run, runs and cost so far, the last two runs, and **Open**.

Your agent suggests at most one routine per thread. Your agent never suggests one mid-task, after **Not now**, or one you already have.

## What a run may do

A run can do what your agent can do in a chat, under the same [permissions](approvals.md). Runs never use your [computers](computers.md), post on [Discord](discord.md) or Telegram, or start [tasks](agents.md#tasks).

When a run needs your OK, the question waits in your [Inbox](/inbox). The run carries on once you answer. **Allow**, **Always allow** and **Deny** work as they do in chats.

Routines made before 2026-12-01 keep what they were allowed to do.

## Answer many runs waiting on the same thing

When several runs of one routine wait on the same request, your [Inbox](/inbox) shows one card for all of them, such as "7 runs are waiting on this". **Allow** or **Deny** on that card answers every run. On [Routines](/agent/routines), the routine's row shows how many of its runs wait on you.

## When a run fails

A run can fail, for example when the model's provider is out of credit. Each failed run shows its error on [Activity](/agent/activity).

After a failure, your agent's routines wait 1 minute before trying again. Each failure in a row doubles the wait, up to 1 hour. The wait ends when a run finishes, or when you answer a question in your [Inbox](/inbox).

## When a model connection stops working

A routine can lose the sign-in for the model it uses, for example when you disconnect a ChatGPT plan or revoke a key. After 3 failures in a row for that reason, Languid turns the routine off. Your [Inbox](/inbox) shows one card for each agent and connection, with a button to reconnect on [Model connections](/settings/models).

Languid turns those routines back on once you reconnect, or once any run on that model works again. You can also turn one back on yourself. A routine you turned off yourself stays off.

## What a routine costs

A routine uses your agent's model unless you pick another. [Credit](/settings/credits) covers [Inkling 2 Small](models.md#models-languid-hosts). Other models need [your own account](models.md#bring-your-own-account).

[Activity](/agent/activity) shows each run and its cost. [Usage](models.md#what-spent-your-credit) breaks spending down by routine.

## Run in the background for less

**Background runs**, under **Model** in your agent's [Settings](/agent/settings?tab=general#model), picks when routine runs get their model:

- **Now** (the default): each step runs right away.
- **Flexible**: each step waits for spare compute, usually within the hour, at a lower price. Settings shows both prices.

Flexible covers routine runs and scheduled wake-ups. Chat, tasks and anything you're waiting on always run now. A step that hasn't run within an hour and a half runs now, at the usual price.

The choice appears for models on your own [Sail key](models.md#connect-a-sail-key). [Activity](/agent/activity) marks flexible runs, and a run still waiting shows **Flexible, waiting for compute**.

## Memory after conversations

When a thread has had no new message for 30 minutes, your agent saves what's worth keeping to their [memory files](agents.md#memory-files). The setting is **Update memory after conversations**, under **Threads** in your agent's [Settings](/agent/settings). It's on by default, and it no longer appears in the list of routines.

## Machines and Wake-ups are now Routines

On 2026-12-01 Machines became Wake-ups, and on 2026-12-02 Wake-ups became Routines. Old links take you to Routines.

Machines that inherited rules from another were merged. Each routine now holds its own full message, rules, model and daily limit. Templates, such as the ones for writing cases or scouting models, are gone.
