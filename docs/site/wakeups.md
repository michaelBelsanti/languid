# Wake-ups

A wake-up is a message your agent gets on its own, at a time you choose or when something changes. Your agent reads the message and does their usual work, in a thread of their own, with no one chatting. Each run costs what a conversation of the same length would.

Add, turn on or turn off wake-ups on [Wake-ups](/agent/wakeups). Each wake-up has an on/off switch at the end of its row. Open a wake-up to see the details, recent runs (each opens its thread), settings and **Delete**. A wake-up that's off doesn't run, and runs it had waiting don't start. When you turn it back on, it runs at its next usual time, with no runs for what it missed while off.

## Add a wake-up

Choose **New wake-up** on [Wake-ups](/agent/wakeups) and fill in:

- **Name:** what you call it.
- **When:** see [When a wake-up runs](#when-a-wake-up-runs).
- **Message:** what your agent gets when they wake up, such as "Summarize what changed in my notes since yesterday."
- **Model:** optional. Your agent's model is the default.
- **On:** leave it checked to start right away.

Then choose **Add wake-up**.

## When a wake-up runs

- **On a schedule:** once, or every so many minutes, hours, days or weeks, starting at a time in your time zone.
- **When something changes:** a new item your agent can read arrives, such as a new [standard](standards.md) saved or a standards run finished. For Languid's own maintainer agents, new shared feedback and new errors also count.
- **When its link is called:** another service, such as GitHub or a script of yours, sends a request to the wake-up's own link. See [Start a wake-up from a link](#start-a-wake-up-from-a-link).

Each wake-up runs at most 50 times a day by default. Your agent can change this when they set one up.

## Start a wake-up from a link

Pick **When its link is called** under **When**. After **Add wake-up**, the wake-up's page shows its link with **Copy**. Anyone with the link can start the wake-up, so keep it private like a password. **New link** makes another and stops the old one working.

Each request to the link starts one run. Your agent gets the message, then what the request sent (32 KB at most), marked as coming from outside. A request your agent shouldn't follow can't give orders: your agent does what the message says.

Try it from a terminal, with your link in place of the example:

```sh
curl -X POST https://languid.ai/hooks/your-link \
  -H 'content-type: application/json' \
  -d '{"note": "The deploy finished"}'
```

The link answers `202` once the run is queued. A wake-up that's off, deleted or given a new link answers `404`, and one that has run its daily limit answers `429`.

**From GitHub:** in your repository's **Settings → Webhooks → Add webhook**, paste the link as the **Payload URL**, choose `application/json`, and pick the events, such as pushes or new issues. Then write the message for what your agent should do with each one, like "Read the new issue and tell me if it needs me today." GitHub sends each delivery once with its own ID, and a delivery GitHub sends again doesn't start a second run. Without such an ID, the same request twice within 10 minutes runs once.

## Ask your agent to set up a wake-up

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent shows the wake-up as a card, and nothing runs until you approve it. Your agent also asks before changing or deleting a wake-up, and [Wake-ups](/agent/wakeups) marks the ones your agent set up.

## Wake-ups your agent suggests

Your agent suggests a wake-up when you repeat a kind of work, say "every", "each morning" or "keep an eye on", or finish a one-off that would plainly repeat. The **Suggested wake-up** card shows what it does, when it runs in your time, the model, and an estimated cost per run (and per month, for a schedule). Models on your own account show no cost.

| Button | Does |
|---|---|
| **Set up** | makes the wake-up |
| **Edit** | change the name, what it does (the message) and when, then **Set up** |
| **Not now** | skips it, with no more suggestions in that thread |

Your agent suggests at most one per thread, never mid-task, never after **Not now**, and never one you have. Once set up, the card becomes a line with the next run, runs and cost so far, the last two runs, and **Open**.

## What a run may do

A run can do what your agent can do in a chat, under the same [permissions](approvals.md). Runs never use your [computers](computers.md), chat on [Discord](discord.md) or Telegram, or start [tasks](agents.md#tasks).

When a run needs your OK, it waits in your [Inbox](/inbox) and carries on once you answer. **Always allow** and **Allow all** work as they do in chats. Wake-ups made before 2026-12-01 keep what they were allowed to do.

## Answer many runs waiting on the same thing

When several runs of one wake-up wait on the same request, your [Inbox](/inbox) shows one card that says how many runs wait on it, such as "7 runs are waiting on this". **Allow** or **Deny** on that card answers all of them. On [Wake-ups](/agent/wakeups), the wake-up's row shows how many of its runs wait on you.

## When a run fails

A run can fail, for example when the model's provider is out of credit. Your agent's wake-ups then wait 1 minute before trying again, and each failure in a row doubles the wait, up to 1 hour. The wait ends when a run finishes, or when you answer a question in your [Inbox](/inbox). Each failed run shows its error on [Activity](/agent/activity).

## What a wake-up costs

A wake-up uses your agent's model unless you pick another. [Credit](/settings/credits) covers [Inkling 2 Small](models.md#models-languid-hosts); other models need [your own account](models.md#bring-your-own-account). Each run and its cost show on [Activity](/agent/activity), and [Usage](models.md#what-spent-your-credit) breaks spending down by wake-up.

## Memory after conversations

Your agent saves what's worth remembering to their [memory](agents.md#memory-blocks) after a conversation goes quiet for 30 minutes. This is the setting **Update memory after conversations** in your agent's [Settings](/agent/settings), under **Threads**, and it's on by default. It no longer appears in the list of wake-ups.

## Machines are now wake-ups

On 2026-12-01 Machines became wake-ups. Machines that inherited rules from another were merged: each wake-up now holds its full message, rules, model and daily limit on its own. Templates, such as the ones for writing cases or scouting models, are gone.
