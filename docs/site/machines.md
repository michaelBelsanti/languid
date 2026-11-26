# Machines

A Machine is a goal your agent works on in the background, and when to run it. Each run gets a thread of its own and costs what a conversation would.

Add, turn on or turn off Machines on [Machines](/agent/machines). Start with **Memory**: after each conversation goes quiet, it keeps your agent's [memory](agents.md#memory-blocks) up to date.

## When a Machine runs

- **After a conversation goes quiet:** 30 minutes by default.
- **On a schedule:** once, or every so often.
- **When a job finishes.**
- **On new items:** once per new item your agent can read, such as shared feedback for Languid's own agents. With quiet minutes set, the Machine waits until new items stop arriving and runs once for all of them. Only your agent sets this one up.

**Daily limit:** 50 runs a day by default.

## Asking your agent to set one up

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent shows the draft as a card for you to approve. Changes and deletes ask you too, and [Machines](/agent/machines) marks the ones your agent set up.

## Suggested Machines

Your agent suggests a Machine when you repeat a kind of work, say "every", "each morning" or "keep an eye on", or finish a one-off that would plainly repeat. The **Suggested Machine** card shows what it does, when it runs in your time, what it may do, the model, and an estimated cost per run (and per month, for a schedule). Models on your own key show no cost.

| Button | Does |
|---|---|
| **Set up** | makes the Machine |
| **Edit** | change it in the card, then **Set up** |
| **Not now** | skips it, with no more suggestions in that thread |

Your agent suggests at most one per thread, never mid-task, and never one you have. Once set up, the card becomes a line with the next run, runs and cost so far, the last two runs, and **Open**.

## Machines that inherit

A Machine can inherit from another of your agent's Machines, the parent. For the child Machine:

- **Goal:** the parent's first, then the child's.
- **Can and Daily limit:** only what both allow.
- **Model:** the child's, or else the parent's.
- **Changes** to the parent apply on each child's next run.
- A chain goes at most four Machines up.

**Templates:** set a parent's **When** to **Only as a template for other Machines** and put the shared rules in the parent. Templates never run by themselves. [Machines](/agent/machines) shows each child under the parent.

## What a Machine may do

A Machine can do only what your agent may do, and only what you allow under **Can**:

- **Edit memory**, with or without **Ask me first**
- **Read what your agent can read**
- **Search the web**, reading only pages its own searches found
- **Notify me**, where you chose in [Notification settings](/settings/notifications) (see [Notifications](notifications.md))

With nothing allowed, a run writes a note. Runs never use your [computers](computers.md), chat on [Discord](discord.md) or start [tasks](agents.md#tasks). When a run needs your OK, it waits in your [Inbox](/inbox). A run's call to an ATProto service you haven't approved, such as reading a Bluesky feed, can't wait in the middle of a script: it doesn't run, and your Inbox offers **Always allow** for that service, so later runs can call it. If your agent's permissions are set to **Allow all**, runs make those calls without asking.

## Model and cost

A Machine uses your agent's model unless you pick another. [Credit](/settings/credits) covers [Inkling 2 Small](models.md#languids-models); other models need [your own account](models.md#bring-your-own-account). Each run and its cost shows on [Activity](/agent/activity).
