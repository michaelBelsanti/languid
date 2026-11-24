# Machines

A Machine is background work your agent does on their own: a goal, and when to run it. Each run happens in a thread of its own and costs what a conversation would.

Open **Machines** from your agent’s menu (click its name at the top of the sidebar) to see them, turn them on or off, or add one. **Memory keeper** reviews each conversation once it goes quiet and keeps your agent's memory up to date.

## When a Machine runs

- After a conversation goes quiet for a while (30 minutes unless you change it).
- On a schedule: once, or every so often.
- When a background job finishes.

Each Machine starts at most 50 runs a day unless you change it.

## Asking your agent to set one up

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent drafts the Machine and asks you to approve it, showing its name, goal, when it runs, the model and what it may do. Changing or deleting a Machine asks you too. On the Machines tab, the ones your agent set up say so.

## What a Machine may do

A Machine can do only what your agent may do, and only what you allow it on top of that: edit memory (with or without asking you first), read, search the web and notify you. With nothing allowed, a run just thinks and writes a note. A run reads only the pages its own searches found, since nobody is there to approve others. **Notify me** sends to the places you chose on [Notifications](/docs/notifications). Runs never use your computers, chat on Discord or start tasks. When a run needs your OK, it waits in your Inbox.

A Machine uses your agent's model unless you pick another. Languid credit covers Inkling 2 Small; any other model needs [your own account](/docs/models#bring-your-own-account).
