# Routines

A routine is a message your agent gets on its own, at a time you choose or when something changes. Your agent reads the message and does their usual work, in a thread of their own, with no one chatting. Each run costs what a conversation of the same length would.

Add, turn on or turn off routines on [Routines](/agent/routines). Each routine has an on/off switch at the end of its row. Open a routine to see the details, recent runs (each opens its thread), settings and **Delete**. A routine that's off doesn't run, and runs it had waiting don't start. When you turn it back on, it runs at its next usual time, with no runs for what it missed while off.

## Add a routine

Choose **New routine** on [Routines](/agent/routines) and fill in:

- **Name:** what you call it.
- **When:** see [When a routine runs](#when-a-routine-runs).
- **Message:** what your agent gets when they wake up, such as "Summarize what changed in my notes since yesterday."
- **Model:** optional. Your agent's model is the default.
- **On:** the switch beside **New routine**. Leave it on to start right away.

Then choose **Add routine**.

## When a routine runs

- **Schedule:** once, or every so many minutes, hours, days or weeks, at a time and from a date in your time zone.
- **Change:** a new item your agent can read arrives, such as a new [eval](evals.md) saved or an eval run finished. For Languid's own maintainer agents, new shared feedback and new errors also count.
- **Link:** another service, such as GitHub or a script of yours, sends a request to the routine's own link. See [Start a routine from a link](#start-a-routine-from-a-link).

Each routine runs at most 50 times a day by default. Your agent can change this when they set one up.

## Start a routine from a link

Pick **Link** under **When**. After **Add routine**, the routine's page shows its link with **Copy**. Anyone with the link can start the routine, so keep it private like a password. **New link** makes another and stops the old one working.

Each request to the link starts one run. Your agent gets the message, then what the request sent (32 KB at most), marked as coming from outside. A request your agent shouldn't follow can't give orders: your agent does what the message says.

Try it from a terminal, with your link in place of the example:

```sh
curl -X POST https://languid.ai/hooks/your-link \
  -H 'content-type: application/json' \
  -d '{"note": "The deploy finished"}'
```

The link answers `202` once the run is queued. A routine that's off, deleted or given a new link answers `404`, and one that has run its daily limit answers `429`.

**From GitHub:** in your repository's **Settings → Webhooks → Add webhook**, paste the link as the **Payload URL**, choose `application/json`, and pick the events, such as pushes or new issues. Then write the message for what your agent should do with each one, like "Read the new issue and tell me if it needs me today." GitHub sends each delivery once with its own ID, and a delivery GitHub sends again doesn't start a second run. Without such an ID, the same request twice within 10 minutes runs once.

## Ask your agent to set up a routine

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent shows the routine as a card, and nothing runs until you approve it. Your agent also asks before changing or deleting a routine, and [Routines](/agent/routines) marks the ones your agent set up.

## Routines your agent suggests

Your agent suggests a routine when you repeat a kind of work, say "every", "each morning" or "keep an eye on", or finish a one-off that would plainly repeat. The **Suggested routine** card shows what it does, when it runs in your time, the model, and an estimated cost per run (and per month, for a schedule). Models on your own account show no cost.

| Button | Does |
|---|---|
| **Set up** | makes the routine |
| **Edit** | change the name, what it does (the message) and when, then **Set up** |
| **Not now** | skips it, with no more suggestions in that thread |

Your agent suggests at most one per thread, never mid-task, never after **Not now**, and never one you have. Once set up, the card becomes a line with the next run, runs and cost so far, the last two runs, and **Open**.

## What a run may do

A run can do what your agent can do in a chat, under the same [permissions](approvals.md). Runs never use your [computers](computers.md), chat on [Discord](discord.md) or Telegram, or start [tasks](agents.md#tasks).

When a run needs your OK, it waits in your [Inbox](/inbox) and carries on once you answer. **Allow**, **Always allow** and **Deny** work as they do in chats. Routines made before 2026-12-01 keep what they were allowed to do.

## Answer many runs waiting on the same thing

When several runs of one routine wait on the same request, your [Inbox](/inbox) shows one card that says how many runs wait on it, such as "7 runs are waiting on this". **Allow** or **Deny** on that card answers all of them. On [Routines](/agent/routines), the routine's row shows how many of its runs wait on you.

## When a run fails

A run can fail, for example when the model's provider is out of credit. Your agent's routines then wait 1 minute before trying again, and each failure in a row doubles the wait, up to 1 hour. The wait ends when a run finishes, or when you answer a question in your [Inbox](/inbox). Each failed run shows its error on [Activity](/agent/activity).

## When a model connection stops working

If a routine fails 3 times in a row because the model's sign-in is gone, such as a disconnected ChatGPT plan or a revoked key, Languid turns the routine off. Your [Inbox](/inbox) shows one card for each agent and connection, with a button to reconnect on [Model connections](/settings/models).

Languid turns those routines back on once you reconnect, or once any run on that model works again. A routine you turned off yourself stays off. Turning a paused routine back on yourself works too.

## What a routine costs

A routine uses your agent's model unless you pick another. [Credit](/settings/credits) covers [Inkling 2 Small](models.md#models-languid-hosts); other models need [your own account](models.md#bring-your-own-account). Each run and its cost show on [Activity](/agent/activity), and [Usage](models.md#what-spent-your-credit) breaks spending down by routine.

## Memory after conversations

Your agent saves what's worth remembering to their [memory](agents.md#memory-files) after a conversation goes quiet for 30 minutes. This is the setting **Update memory after conversations** in your agent's [Settings](/agent/settings), under **Threads**, and it's on by default. It no longer appears in the list of routines.

## Machines and Wake-ups are now Routines

On 2026-12-01 Machines became Wake-ups, and on 2026-12-02 Wake-ups became Routines. Old links take you to Routines. Machines that inherited rules from another were merged: each routine now holds its full message, rules, model and daily limit on its own. Templates, such as the ones for writing cases or scouting models, are gone.
