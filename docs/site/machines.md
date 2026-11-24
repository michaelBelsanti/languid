# Machines

A Machine is background work your agent does on their own: a goal, and when to run it. Each run happens in a thread of its own and costs what a conversation would.

Open **Machines** from your agent’s menu (click your agent’s name at the top of the sidebar) to see them, turn them on or off, or add one. **Memory** reviews each conversation once it goes quiet and keeps your agent's memory up to date.

## When a Machine runs

- After a conversation goes quiet for a while (30 minutes unless you change it).
- On a schedule: once, or every so often.
- When a background job finishes.
- When something new arrives that your agent can read, such as shared feedback for Languid's own agents. Your agent sets this one up; each new item gets one run.

Each Machine starts at most 50 runs a day unless you change it.

## Asking your agent to set one up

Ask in the chat, for example: "Every morning at 8, summarize what changed in my notes." Your agent drafts the Machine and shows it to you as a card in the chat. Changing or deleting a Machine asks you too. On the Machines tab, the ones your agent set up say so.

## Suggested Machines

Your agent also suggests a Machine when you ask for the same kind of work again, say "every", "each morning" or "keep an eye on", or finish a one-off that would plainly repeat. Your agent says why in one sentence, then shows a **Suggested Machine** card: its name, what it does, when it runs in your time, what it may do, the model, and about what each run costs (and each month, for a schedule). The cost is an estimate from the model's price; it isn't shown for models on your own key.

- **Set up** makes the Machine.
- **Edit** opens its name, what it does, when it runs and what it may do inside the card. Set up then makes your version.
- **Not now** leaves it, and your agent won't suggest another Machine in that thread.

Once a Machine is set up, the thread keeps a line for it where the card was: when it runs next, how many runs it has made, what they have cost so far, its last two runs, and **Open** for its page. Your agent suggests at most one Machine per thread, never in the middle of a task, and never one you already have.

## Machines that inherit

A Machine can inherit from another of your agent's Machines. Each run starts with the parent's goal, then its own. It may do only what both allow, starts no more runs a day than either one's limit, and uses its own model or else the parent's. Change the parent, and every Machine that inherits from it works the new way on its next run.

A parent that never runs on its own works as a template: set its **When** to **Only through the Machines that inherit from it** and put the rules every child shares in it. On the Machines tab, each Machine sits under the one it inherits from, and its page shows the goal it inherits. A chain goes at most four Machines up.

## What a Machine may do

A Machine can do only what your agent may do, and only what you allow it on top of that: edit memory (with or without asking you first), read, search the web and notify you. With nothing allowed, a run just thinks and writes a note. A run reads only the pages its own searches found, since nobody is there to approve others. **Notify me** sends to the places you chose on [Notifications](/docs/notifications). Runs never use your computers, chat on Discord or start tasks. When a run needs your OK, it waits in your Inbox.

A Machine uses your agent's model unless you pick another. Languid credit covers Inkling 2 Small; any other model needs [your own account](/docs/models#bring-your-own-account).
