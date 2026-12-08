# Standards

A standard is a test for your agent: a moment from a past conversation, plus your note on what a good reply looks like. Before you change your agent's [model](models.md) or [instructions](agents.md#write-your-agents-instructions), Languid replays your standards against the new setup, so you see whether the change breaks something that already works.

Open [Standards](/agent/standards) from the menu under your agent's name to see your standards, check them, and see how each check went.

## Add a standard

1. Under any reply, click thumbs up if it was good or thumbs down if it was wrong.
2. Say what was good, or what your agent should have done instead.
3. Click **Send feedback**. Languid keeps the conversation up to that reply, your note, and your agent's [memory](agents.md#memory-blocks) as it was. **Undo** right after takes it back, and **View** opens its page.

Feedback is always held out: your agent never sees it, so it shows whether your agent really learned rather than studied the answer.

Your agent can write standards too. They're listed with a pencil, and **Check now** counts only yours.

## Check your agent against your standards

The top of the page says how many of your tests your agent passes, when it was last checked and on which model, and how many passed the check before.

**Check now** runs each of your tests a few times on a copy of your agent. Real conversations and memory stay as they are. A test counts as passed only when every try passes. Check before you change the model or instructions.

Under it, **Tests** lists each one with its last tries (✓ or ✗). Held-out ones are marked **Private**. **Past checks** lists earlier checks; open one to see each test try by try and what failed.

Each piece of feedback has its own page: your note, the reply you flagged, and **Check now**, which runs it against your agent now. **Developer details** at the foot show what the check asks, how it's graded, and every trial with its transcript.

## Turn feedback into practice

`languid eval examine <handle> <feedback>` reads one piece of your feedback and works out what it means in checks a script can run. "Too many questions" becomes "at most one question per reply". It keeps a check only if it fails the reply you flagged and passes a fixed version of it. Then it writes about 20 practice standards: new messages, modelled on your own recent ones, where the same problem could show up. They hold those checks and are tagged `practice`.

Your feedback itself stays held out. The practice set is what your agent can learn from; your feedback is what shows whether it did. Add `--baseline 1` to check your agent on the practice set straight away, and `languid eval results <handle> <run>` to see a run's pass rates again.

## Every correction becomes a test

`languid eval sleep <handle> --nightly on` gives your agent a pass over each day's conversations while it's idle. Where you corrected it, asked again, stopped it or said no, it writes a check and practice standards for the lesson, and keeps the check only if it would have caught the reply and passes the replies you liked. Where you thanked it or acted on its reply, it writes a standard so that stays good. It spends at most $0.50 of credit a night. `languid eval sleep <handle>` runs it now, and each run prints what it added with an `--undo` line.

## Fixes in your Inbox

When the nightly pass or `languid eval fix` finds a few lines of instructions that fix a lesson, your agent is checked with and without them on the lesson's held-out standards and a regression set. If the lines win by more than chance and break nothing, they show up in your [Inbox](/inbox):

| Shows | |
| --- | --- |
| New habits | the lines added to the end of your agent's instructions |
| Tests pass | held-out standards passed with the lines, and before |
| Before and After | one reply that failed before and passes with the lines |
| Details | the pass rates, the regression set, and the run, trial by trial |

If earlier standards fail with the lines, the card says how many.

**Approve** adds the lines, and **Undo** right after takes them out again. **Skip** turns the suggestion down. `languid agent instructions <handle>` shows the instructions, and `--set`, `--append` and `--undo` change them from the terminal.

## What checks cost, and how to limit them

- Checks spend [credit](models.md#pay-with-languid-credit), like a conversation.
- A judge model grades the checks that need judgment. On Languid it's Qwen3.5 9B by default, the model behind Auto. The judge answers yes or no to each item of the standard's rubric, and the check passes when every answer is yes. It costs a fraction of a cent per check, paid from your credit; without credit, your agent's own model judges. Pick another under **Developer details** on the [Standards](/agent/standards) page.
- **Checks a day**, under **Developer details**, caps how many tries your agent may start without you. **Trials per test** there sets how many times **Check now** runs each test (3 by default).

## For developers

In the code and the [command line](commands.md), standards are called evals (`languid eval add`, `languid eval run`). [Evals](../evals.md) covers the case format, graders, runs and the training corpus.
