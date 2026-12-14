# Evals

Evals are tests your agent keeps passing, made from your corrections.

For example: your agent asked three questions in one reply, and you noted "ask one question at a time". That moment and your note become an eval.

An eval is a moment from a past conversation, plus your note on what a good reply looks like. Before you change your agent's [model](models.md) or [instructions](agents.md#write-your-agents-instructions), check your evals against the new setup. You see whether the change breaks something that already works.

Open [Evals](/agent/evals) from the menu under your agent's name to see your evals, check them, and see how each check went.

## Add an eval

1. Under any reply, click thumbs up if it was good or thumbs down if it was wrong.
2. Say what was good, or what your agent should have done instead.
3. Click **Send feedback**.

Languid keeps the conversation up to that reply, your note, and your agent's [memory](agents.md#memory-files) as it was. **Undo** right after takes it back. **View** opens the eval's page.

Your agent never sees your feedback. So a passing eval shows that your agent learned the lesson, with no chance to study the answer.

Your agent can write evals too. They're listed with a pencil. **Check now** counts only yours.

## Check your agent against your evals

Before you change the model or instructions, press **Check now** on [Evals](/agent/evals). Languid runs each of your tests a few times on a copy of your agent. Your real conversations and memory stay as they are. A test passes only when every try passes.

The top of the page shows:

- how many of your tests your agent passes
- when they were last checked, and on which model
- how many passed the check before

**Tests** lists each test with its last tries (✓ or ✗). Held-out tests are marked **Private**. **Past checks** lists earlier checks. Open one to see each test try by try, and what failed.

Each piece of feedback has its own page: your note, the reply you flagged, and **Check now** for that test alone. **Developer details** at the foot show what the check asks, how it's graded, and every trial with its transcript.

## Write an eval

Choose **New eval** on the Evals page. Give it a name and a few items, one short line each, such as "Answers in grams" or "No exclamation marks". Press Enter to add the next item. Each item is graded on its own, so keep each to one thing.

An eval you write here grades your agent's replies, shown beside each reply in the chat. It has no message to start from, so it isn't run by **Check now**. It shows a **Grading** tag in the list; select it to change or delete it.

## See how your agent is doing

Turn on **Grade every reply** under **How <agent> is doing** on the Evals page, or run `languid agent grading <handle> on`.

After each run, a small AI model reads your agent's reply, on any channel. The model answers yes or no for each of your evals. Grading doesn't run your agent's model again.

- **Cost:** about a cent a day for a busy agent, at most $0.10 a day, from your credit. With no credit, grading waits.
- **In the chat:** each graded reply lists your evals in the right margin, with a check or an X beside each and a score such as 3/4. An eval whose rubric is a list is graded item by item: its name, then each item with its own check or X. An eval that doesn't come up in a turn isn't marked as failed: it's left out of the score and counted in one line, such as "3 checks not applicable"; hover it to see which. The score counts items. Evals saved from a 👍 or 👎 are about that one conversation, so they aren't used to grade other replies. On a narrower window or a phone, the score is a small tag next to the reply's buttons. A reply that is still being graded shows a turning arc, and its grade appears a few seconds after the reply.
- **On the Evals page:** each eval's pass rate over the last 7 and 30 days, with a trend. The latest replies that failed an eval are listed, linked to their threads.
- **Learning:** the nightly pass can [learn from](#learn-from-your-corrections-every-night) those replies.

Grading is off until you turn it on. When you save your first eval, the Evals page asks once.

## Turn feedback into practice

`languid eval examine <handle> <feedback>` turns one piece of your feedback into checks a script can run. For example, "Too many questions" becomes "at most one question per reply".

1. The command keeps a check only if it fails the reply you flagged and passes a fixed version of it.
2. Then it writes about 20 practice evals, tagged `practice`. Each is a new message, modelled on your own recent ones, where the same problem could show up.

Your agent can learn from the practice set. Your feedback stays held out, and shows whether your agent learned.

- Add `--baseline 1` to check your agent on the practice set straight away.
- Run `languid eval results <handle> <run>` to see a run's pass rates again.

## Learn from your corrections every night

Languid can read your agent's conversations each night and turn your corrections into evals. This spends your [credit](models.md#pay-with-languid-credit): up to $0.50 a night.

- Where you said no, asked again, stopped a run or turned down a call, Languid writes a test for the lesson.
- Where you thanked your agent or acted on a reply, Languid writes a test that keeps that reply as good.

Turn it on under **Learn from your corrections** on [Evals](/agent/evals):

| Row | What it does |
| --- | --- |
| Every night | Reads the day's conversations at 10:00 UTC (2 AM Pacific), up to $0.50 of credit |
| Last 7 days | **Run now** reads the last week once, up to $1.00 of credit. Reload the page after a few minutes |

The fold under them says when Languid last looked, how many replies it read, and each lesson it found, kept or dropped with the reason.

### Whose messages count

Only your own messages count as corrections, and those of the [members](agents.md#add-members) you added under **Settings → Permissions → Members**. Messages from anyone else, such as a Discord guest or a Bluesky or Colibri mention, never make a lesson.

### How Languid keeps a lesson

Languid keeps a lesson only when its test passes three checks:

- It fails the reply you corrected.
- It passes a better version of that reply.
- It passes every reply you liked.

A lesson about wording, such as "ask one question at a time", is tried on a rewrite of the reply. A lesson about what your agent did, such as "read the thread before answering", is tried on a replay. In a replay, a copy of your agent answers your message again, with the lesson added to the instructions. The judge reads what the copy did. The copy can't reach your computers, any question it asks gets a no, and Languid deletes it afterwards.

Each kept lesson gets about 8 practice evals your agent can learn from, and 4 private ones your agent never sees. Languid skips a lesson your existing evals already cover.

### Undo a night's lessons

Each look prints what it added, with an undo line. From a terminal:

```sh
languid eval sleep <handle> --since 7d        # look now
languid eval sleep <handle> --nightly on      # or off
languid eval sleep <handle> --undo <pass>     # take back everything one look added
```

## Fixes in your Inbox

A nightly look or `languid eval fix` can find a few lines of instructions that fix a lesson. Languid then checks your agent with and without them, on the lesson's held-out evals and a regression set. If the lines win by more than chance and break nothing, they show up in your [Inbox](/inbox):

| Shows | |
| --- | --- |
| New habits | the lines added to the end of your agent's instructions |
| Tests pass | held-out evals passed with the lines, and before |
| Before and After | one reply that failed before and passes with the lines |
| Details | the pass rates, the regression set, and the run, trial by trial |

If earlier evals fail with the lines, the card says how many.

**Approve** adds the lines, and **Undo** right after takes them out again. **Skip** turns the suggestion down.

`languid agent instructions <handle>` shows the instructions. Its `--set`, `--append` and `--undo` flags change them from the terminal.

## What checks cost, and how to limit them

- Checks spend [credit](models.md#pay-with-languid-credit), like a conversation.
- A judge model grades the checks that need judgment. On Languid the judge is Jev by default, the model behind Auto.
- The judge answers yes or no to each item of the eval's rubric. The check passes when every answer is yes.
- Judging costs a fraction of a cent per check, from your credit. Without credit, your agent's own model judges. Pick another judge under **Developer details** on the [Evals](/agent/evals) page.
- **Checks a day**, under **Developer details**, caps how many tries can start without you.
- **Trials per test**, also there, sets how many times **Check now** runs each test (3 by default).

## For developers

The [command line](commands.md) has `languid eval add` and `languid eval run`. [Evals for developers](../evals.md) covers the case format, graders, runs and the training corpus.
