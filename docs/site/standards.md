# Standards

Standards are tests your agent keeps passing, made from your corrections.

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

## See how your agent is doing

Turn on **Grade every reply** under **How <agent> is doing** on the Standards page (or `languid agent grading <handle> on`). After each run, a small decision model reads the agent's reply, on any channel, and answers yes or no for each of your standards. It never runs your agent's model again, so it costs about a cent a day for a busy agent, at most $0.10 a day, from your credit; with no credit it waits.

The page then shows each standard's pass rate over the last 7 and 30 days, with a trend, and the latest replies that failed one, linked to their threads. The sleep-time pass can [learn from](#learn-from-your-corrections-every-night) those replies. Grading is off until you turn it on; when you save your first standard, the Standards page asks once.

## Turn feedback into practice

`languid eval examine <handle> <feedback>` reads one piece of your feedback and works out what it means in checks a script can run. "Too many questions" becomes "at most one question per reply". It keeps a check only if it fails the reply you flagged and passes a fixed version of it. Then it writes about 20 practice standards: new messages, modelled on your own recent ones, where the same problem could show up. They hold those checks and are tagged `practice`.

Your feedback itself stays held out. The practice set is what your agent can learn from; your feedback is what shows whether it did. Add `--baseline 1` to check your agent on the practice set straight away, and `languid eval results <handle> <run>` to see a run's pass rates again.

## Learn from your corrections every night

Languid can read your agent's conversations each night and turn what you corrected into standards. Where you said no, asked again, stopped a run or turned down a call, it writes a test for the lesson. Where you thanked your agent or acted on a reply, it writes a test that keeps that reply as good. This spends your [credit](models.md#pay-with-languid-credit): up to $0.50 a night.

Turn it on under **Learn from your corrections** on [Standards](/agent/standards):

| Row | What it does |
| --- | --- |
| Every night | Reads the day's conversations at 10:00 UTC (2 AM Pacific), up to $0.50 of credit |
| Last 7 days | **Run now** reads the last week once, up to $1.00 of credit. Reload the page after a few minutes |

The fold under them says when Languid last looked, how many replies it read, and each lesson it found, kept or dropped with the reason.

### Whose messages count

Only your own messages, and those of the [members](agents.md#add-members) you added under **Settings → Permissions → Members**, count as corrections. Anyone else who talks to your agent (a Discord guest, a Bluesky or Colibri mention) never writes a lesson.

### How Languid keeps a lesson

Languid keeps a lesson only when its test would have caught the reply you corrected, passes a better version of it, and passes every reply you liked. A lesson about wording ("ask one question at a time") is tried on a rewrite of the reply. A lesson about what your agent did ("read the thread before answering") is tried on a replay: your agent answers your message again on a copy of itself, with the lesson added to your agent's instructions, and the judge reads what it did. The copy can't reach your computers, asks of it are turned down, and it's deleted afterwards.

Each kept lesson gets about 8 practice standards your agent can learn from and 4 private ones it never sees. A lesson your existing standards already cover is skipped.

### Undo a night's lessons

Each look prints what it added, with an undo line. From a terminal:

```sh
languid eval sleep <handle> --since 7d        # look now
languid eval sleep <handle> --nightly on      # or off
languid eval sleep <handle> --undo <pass>     # take back everything one look added
```

## Fixes in your Inbox

When a nightly look or `languid eval fix` finds a few lines of instructions that fix a lesson, your agent is checked with and without them on the lesson's held-out standards and a regression set. If the lines win by more than chance and break nothing, they show up in your [Inbox](/inbox):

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
- A judge model grades the checks that need judgment. On Languid it's Jev by default, the model behind Auto. The judge answers yes or no to each item of the standard's rubric, and the check passes when every answer is yes. It costs a fraction of a cent per check, paid from your credit; without credit, your agent's own model judges. Pick another under **Developer details** on the [Standards](/agent/standards) page.
- **Checks a day**, under **Developer details**, caps how many tries your agent may start without you. **Trials per test** there sets how many times **Check now** runs each test (3 by default).

## For developers

In the code and the [command line](commands.md), standards are called evals (`languid eval add`, `languid eval run`). [Evals](../evals.md) covers the case format, graders, runs and the training corpus.
