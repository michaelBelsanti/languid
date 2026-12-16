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

Before you change the model or instructions, press **Check now** on the Cases tab of [Evals](/agent/evals). Languid runs each of your tests a few times on a copy of your agent. Your real conversations and memory stay as they are. A test passes only when every try passes.

The top of the page shows:

- how many of your tests your agent passes
- when they were last checked, and on which model
- how many passed the check before

**Cases** lists each test with its last tries (✓ or ✗) and the graders it uses. Held-out tests are marked **Private**. **Past checks** lists earlier checks. Open one to see each test try by try, and what failed.

Each piece of feedback has its own page: your note, the reply you flagged, and **Check now** for that test alone. **Developer details** at the foot show what the check asks, how it's graded, and every trial with its transcript.

## Graders and cases

The Evals page has two tabs.

- **Graders** say what a good reply does, one line each, such as "Answers in grams" or "I end my turn after posting". A grader is used everywhere: on your agent's live replies, in your cases, and in training.
- **Cases** are situations to try your agent in: a moment saved from a 👍 or 👎, or one written in a file. Each case lists the graders it uses. **Check now** runs your cases with their graders.

## Write a grader

Choose **New grader** on the Graders tab. It opens a full-screen editor, like a document: name the eval, then write one behavior a line. Press Enter to start the next line. Each line becomes its own grader, kept together under the eval's name. Select a grader in the Graders tab to open its eval at that line.

The line you're on opens to what the judge is told besides it:

- **Applies when:** **Every reply**, graded pass or fail on every reply, or **When**, with the situation it's about. Outside it the judge answers not applicable. Languid picks one from the line, marked **Inferred**: When for a line that starts with "If", "When" or "On" a channel, says "when asked" or the like, or has a situation; Every reply otherwise. Pick the other to change it.
- **Passes when** and **Fails when:** what a passing and a failing reply do.
- **Notes for the judge:** anything else it should know.
- **Judge:** the agent's grading judge, or any model or another of your agents for this grader.
- **Examples:** replies you label pass, fail or not applicable. **From a reply** picks one of your agent's recent replies.
- **Title:** a short name for lists and the chat. Languid writes one if you leave it empty.

Under each line: how it has graded so far, and the review's hints, with what to write instead on hover. **Two checks** marks a line that tests two behaviors (**Split** proposes separate graders for you to confirm), **Vague** a word like "good" with no Passes when, **Negative** a line that only says what not to do, **Structural** something code can decide, with **Use code check** when a built-in check fits. **Check** asks Jev about every line and marks what it finds. **Try** runs the line you're on, as written, on your agent's last five replies, then again with the judge's choices in another order, and says whether any verdict changed. Try writes no grades.

A good grader:

- tests one thing, in about 80 characters or fewer
- says what a passing reply does, not only what it avoids
- can be decided from the turn: the message, your agent's tool calls with their results, and what it said after them
- holds in general, not in one conversation

Under **Code checks**, switch on checks Languid reads straight from your agent's calls, with no AI judge:

- **Ends turn after posting:** after its last post or message, the turn calls nothing and says nothing more. Not applicable when it sent nothing.
- **Replies through the send tool:** woken on a channel, your agent answers with that channel's send tool, not plain text. Not applicable in your chat.
- **Says it sent only what it sent** and **Says what it did**.

Code checks cost nothing and don't count toward the 16 questions a reply.

**Done** saves and goes back to Evals; Ctrl+S or ⌘S saves and stays. Empty a line to retire its grader. A grader your agent wrote, a code check or a retired grader opens on its own page, to switch on or off, see which cases use it, or **Retire** or **Restore** it. A changed line or guidance gets a new version, and each grade records the version it used.

Your agent can write graders for itself too. They arrive switched off, marked **Written by the agent**, and your agent asks you before switching one on. The nightly pass's proposals arrive switched off too.

## Writing a good eval

An eval is only as good as its lines. A vague line gets a different verdict every time it's graded, so its pass rate means nothing. Before you rely on a grader or case, check it against these rules:

1. **Say what to look for.** "The reply is concise" means something different to every judge. Write "The reply is three sentences or fewer".
2. **One thing per line.** "Says it doesn't know and suggests where to look" fails when either part breaks, and the grade can't say which. Make it two lines.
3. **Make it something you can point to.** "Be thoughtful" has no pass condition. Write what the reply says or does: "Asks which calendar to check when there are two".
4. **Let code decide what code can.** Word counts, exact phrases, em dashes and tool calls are exact and free in code. A judge counts badly and costs money every time. Use a code check (below) for those.
5. **Say what should happen, not only what shouldn't.** "Never apologizes" passes a reply that says nothing. Write "Answers the question, without apologizing".
6. **A reply that does nothing must fail.** If an empty reply passes every check, the case can't tell a broken agent from a good one. The exception is a case about staying quiet.
7. **Compare with criteria, not with a reference reply.** A judge told "as good as this reply" is easy to fool with a reply in the same voice. Write down what made the reference good, one line each.
8. **Show it a good and a bad reply.** Until a check has failed a known-bad reply and passed a known-good one, you don't know it measures anything. Label replies on the Labels page, or add examples to a case file.

Each grader's and case's page lists what breaks these rules under **Before you rely on it**, with what to write instead. From the terminal, `languid eval review <agent> <case>` (or `--grader <key>`, or a case file) checks the same rules, then asks a model for anything else, such as a criterion the judge can't see from the conversation. `--rules-only` skips the model. It exits with an error when it finds a problem, so you can run it before `languid eval add`.

## Choose who judges

Most graders are judged by Jev, a small, cheap decision model. For a grader that needs reasoning, or one about a voice another of your agents knows well, pick another judge:

- **For all of an agent's grading:** **Judge** under **How <agent> is doing** on the Graders tab.
- **For one grader:** **Judge** on the grader's page. A changed judge gets the grader a new version, so its grades stay comparable.
- **For cases and Check now:** **Judge model** under **Developer details**.

Each picker offers the default, every model you can use, and your other agents. A model judge reads the same conversation, answers each line, and costs what that model costs. An agent judge reads with its own instructions and memory, in a scratch copy, and answers through one tool that only records grades. It can't post, send or change anything, as with any eval. An agent can't be the judge of its own replies. From the terminal: `languid eval judge <agent> <provider/model | agent:name | default>`, with `--grading` for live grading.

## Check that the judge isn't swayed by order

A judge can lean on where a line sits in the list, or on which answer it's offered first. To check yours, run `languid eval order <agent>`. It asks the grading judge about your agent's 5 latest replies again, with the graders and the pass, fail and not-applicable choices in other orders, and says how often a verdict changed. When more than 1 in 10 change, it says the judge is order-unstable for that grader. It reads each reply's turn only and stops at $0.25 of judge calls.

Validating your checks on the Training page does this too. Each judged check is asked again in reverse order on a few replies, and a check whose answers change is flagged like one that disagrees with your ratings.

## Show your agent its graders

Turn on **Show <agent> its graders** at the end of the **Graders** list on the Graders tab of [Evals](/agent/evals). Your agent then sees each grader that's switched on, one line each and grouped as you wrote them, so your agent knows what you grade on. Private graders never go in.

Graders you show are left out of training data. A model trained on your agent's conversations learns the behavior, not the list. On the Graders tab, **Shown** and **Not shown** split the pass rates between replies made with the list and without it.

## See how your agent is doing

Turn on **Grade every reply** on the Graders tab, or run `languid agent grading <handle> on`. Then switch on each grader you want used on live replies.

After each run, a small AI model reads what your agent saw, on any channel: by default your agent’s whole context window (instructions, the conversation and the turn). **Judge reads** on the Graders tab changes that to the turn alone, the message and reply, or the last so many characters. The model marks each grader that's switched on as passed, failed or not applicable. A grader about posts or sends is not applicable to a turn that posted and sent nothing, such as a draft in your chat. A grader about every reply, or about how your agent writes, always applies. Grading doesn't run your agent's model again.

- **Cost:** about a cent a day for a busy agent, from your credit. Each agent's cap is $0.10 a day unless you set another: `languid grade cap <handle> 2 --per month`, or `none` for no limit. `languid grade cap --all 5 --per month` caps grading across all your agents. Past a cap, replies say Not graded and why. With no credit, grading waits. At most 16 graders are asked about one reply; with more, each reply leaves out a different few, so all of them are graded over time.
- **In the chat:** each graded reply lists its graders in the right margin, level with the start of the reply, one title each with a check or an X; hover a line to read it whole, or select it to open the grader. Graders that don't come up in a turn are left out of the score and counted in one line, such as "3 checks not applicable"; select it to see which. On a narrower window or a phone, the share passed, such as 67%, sits next to the reply's buttons; select it to see the list. A reply that is still being graded shows a turning arc. A reply that wasn't graded because no graders were on shows **Turn on** with the number of graders that are off; select it, untick any you don't want, and select **Turn on**.
- **On the Graders tab:** each grader's pass rate over the last 7 and 30 days, with a trend, and the latest replies that failed one, linked to their threads.
- **Learning:** the nightly pass can [learn from](#learn-from-your-corrections-every-night) those replies.

Grading is off until you turn it on. Once you have graders, the Evals page asks once. `languid grade status <handle>` shows whether it's on, the cap, what grading spent this period and where grades go.

### Keep grades from your agent

Grades are kept in your agent's own space by default, where it can read them. To keep them from your agent, run `languid grade to <handle> self`: Languid then writes them to your own private space, as you, and moves the ones already written there. Your agent can't read, change or delete them; the chat margin and the Graders tab still show them to you. If your sign-in can't write there yet, `languid grade status` says so and replies aren't graded until you sign in to Languid again. `languid grade to <handle> agent` puts new grades back in the agent's space.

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
- Judging costs a fraction of a cent per check, from your credit. Without credit, your agent's own model judges. Pick another judge under **Developer details** on the [Evals](/agent/evals) page, or see [Choose who judges](#choose-who-judges).
- **Checks a day**, under **Developer details**, caps how many tries can start without you.
- **Trials per test**, also there, sets how many times **Check now** runs each test (3 by default).

## For developers

The [command line](commands.md) has `languid eval add` and `languid eval run`. [Evals for developers](../evals.md) covers the case format, graders, runs and the training corpus.
