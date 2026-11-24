# Standards

A standard is a moment from a conversation plus what a good reply looks like. Languid checks your agent against your standards before you change the [model](models.md) or [instructions](agents.md#instructions), so a change can't quietly undo what already works.

Open [Standards](/agent/standards) from the menu under your agent's name to see your standards, check them, and see how each check went.

## Add a standard

1. Under any reply, click 👍 if it was good or 👎 if it was wrong.
2. Say what was good, or what your agent should have done.
3. To keep the standard out of your agent's sight, tick **Hold out**.
4. Click **Save as a standard**. Languid keeps the conversation up to that reply, your note, and your agent's [memory](agents.md#memory-blocks) as it was.

Your agent can write standards too. The gate counts only yours and the held-out ones.

## Check them

| Button | What it does |
| --- | --- |
| **Check all** | Runs every standard a few times (**Trials per standard**) on a copy of your agent. Real conversations and memory stay as they are. |
| **Run the gate** | Checks your standards and the held-out ones. Passes only when every trial passes. |

Each standard's page shows what the standard asks, how it's graded, and every trial with its transcript.

## Cost and settings

- Checks spend [credit](models.md#credit), like a conversation.
- A judge model grades the checks that need judgment. Pick the judge under **Settings** on the [Standards](/agent/standards) page.
- **Trials a day** caps how many trials your agent may start without you.

## Before you change the model or instructions

In **Settings**, next to **Save** for the model and the instructions, **Check against standards** tries the change first. On Languid credit, you see about what the check costs before it runs. Each standard then runs once on a copy of your agent with the new model or instructions, while your agent keeps working as before.

When the check is done, you see how many standards pass and which ones failed. **Switch anyway** (or **Switch**, when every one passes) makes the change; **Keep current** leaves your agent as it is. **See every check** opens the run on the Standards page.

The button shows once your agent has a standard of yours or a held-out one. A check runs only while your agent has trials left for the day; set how many under **Settings** on the Standards page.

## For developers

Standards are evals in the code and the [command line](commands.md): `languid eval add`, `languid eval run` and the `ai.languid.eval.*` lexicons. [Evals](../evals.md) covers the case format, graders, runs and the training corpus.
