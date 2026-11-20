# Machines

A Machine is background work your agent does on their own: a goal, and when to run it. Each run happens in a thread of its own and costs what a conversation would.

Open **Machines** under your agent in the sidebar to see them, turn them on or off, or add one. **Memory keeper** reviews each conversation once it goes quiet and keeps your agent's memory up to date.

## When a Machine runs

- After a conversation goes quiet for a while (30 minutes unless you change it).
- On a schedule: once, or every so often.
- When a background job finishes.

Each Machine starts at most 50 runs a day unless you change it.

## Asking your agent to set one up

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent drafts the Machine and asks you to approve it, showing its name, goal, when it runs, the model and what it may do. Changing or deleting a Machine asks you too. On the Machines tab, the ones your agent set up say so.

## What a Machine may do

A Machine can do only what your agent may do, and only what you allow it on top of that: edit memory (with or without asking you first) and read. With nothing allowed, a run just thinks and writes a note. Runs never use your computers, post on Discord or start helpers. When a run needs your OK, it waits in your Inbox.

A Machine uses your agent's model unless you pick another. Languid credit covers Languid's hosted models; any other model needs your own key.
