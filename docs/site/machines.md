# Machines

A Machine is a job your agent does in the background without you asking each time: a goal, plus when to work on it. Each run gets a thread of its own and costs what a conversation of the same length would.

Add, turn on or turn off Machines on [Machines](/agent/machines): each one has an on/off switch at the end of its row. A Machine that's off doesn't run, and runs it had waiting don't start. When you turn it back on, it runs at its next usual time, with no runs for what it missed while off. Start with **Memory**: after each conversation goes quiet, it keeps your agent's [memory](agents.md#memory-blocks) up to date.

## When a Machine runs

- **After a conversation goes quiet:** 30 minutes after the last message, by default. A conversation where your agent is waiting on your answer doesn't count until you reply, unless your agent sets the Machine to include those.
- **On a schedule:** once, or every so often.
- **When a background command finishes** on one of your [computers](computers.md#commands-that-run-longer-than-10-seconds).
- **On new items:** once per new item your agent can read, such as shared feedback for Languid's own agents. With quiet minutes set, the Machine waits until new items stop arriving and runs once for all of them. Only your agent sets this one up.

Each Machine runs at most 50 times a day by default. Change this with **Daily limit** on the Machine.

## When a run fails

A run can fail, for example when the model's provider is out of credit. Your agent's Machines then wait 1 minute before trying again, and each failure in a row doubles the wait, up to 1 hour. The wait ends when a run finishes, or when you answer a question in your [Inbox](/inbox). Each failed run shows its error on [Activity](/agent/activity).

## Ask your agent to set up a Machine

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent shows the Machine as a card, and nothing runs until you approve it. Your agent also asks before changing or deleting a Machine, and [Machines](/agent/machines) marks the ones your agent set up.

## Machines your agent suggests

Your agent suggests a Machine when you repeat a kind of work, say "every", "each morning" or "keep an eye on", or finish a one-off that would plainly repeat. The **Suggested Machine** card shows what it does, when it runs in your time, what it may do, the model, and an estimated cost per run (and per month, for a schedule). Models on your own key show no cost.

| Button | Does |
|---|---|
| **Set up** | makes the Machine |
| **Edit** | change it in the card, then **Set up** |
| **Not now** | skips it, with no more suggestions in that thread |

Your agent suggests at most one per thread, never mid-task, and never one you have. Once set up, the card becomes a line with the next run, runs and cost so far, the last two runs, and **Open**.

## Share rules between Machines

A Machine (the child) can inherit from another of your agent's Machines (the parent). The child then combines both:

- **Goal:** the parent's first, then the child's.
- **Can and Daily limit:** only what both allow.
- **Model:** the child's, or else the parent's.
- **Changes** to the parent apply on each child's next run.
- A chain goes at most four Machines up.

**A parent that only shares rules:** set its **When** to **Only through Machines that inherit from this one** and put the shared rules in it. It never runs by itself. [Machines](/agent/machines) shows each child indented under its parent.

## Choose what a Machine may do

A Machine can do only what your agent may do, and only what you allow under **Can**:

- **Edit memory**, with or without **Ask me first**
- **Read what your agent can read**
- **Search the web**, reading only pages its own searches found
- **Notify me**, where you chose in [Notification settings](/settings/notifications) (see [Notifications](notifications.md))

With nothing allowed, a run can only write a note in its thread. Runs never use your [computers](computers.md), chat on [Discord](discord.md) or start [tasks](agents.md#tasks). When a run needs your OK, it waits in your [Inbox](/inbox) and carries on once you answer. That includes using a service you haven't approved yet, such as reading a Bluesky feed. **Always allow** there lets later runs use that service without asking. If your agent's permissions are set to **Allow all**, runs use such services without asking.

## Answer many runs waiting on the same thing

When several runs of one Machine wait on the same request, your [Inbox](/inbox) shows one card that says how many runs wait on it, such as "7 runs are waiting on this". **Allow** or **Deny** on that card answers all of them. On [Machines](/agent/machines), the Machine's row shows how many of its runs wait on you.

## What a Machine costs

A Machine uses your agent's model unless you pick another. [Credit](/settings/credits) covers [Inkling 2 Small](models.md#models-languid-hosts); other models need [your own account](models.md#bring-your-own-account). Each run and its cost shows on [Activity](/agent/activity).
