# Annotation

People marking an agent's outputs: the one primitive every human-judgment consumer reads (Cameron, 2026-12-14: "we should have infrastructure for that -- we may often want users to label data"). It began as a one-off page for rating 100 of Void's replies; it is now general for any agent. Code: `src/annotate.ts` (records), `src/annotate-service.ts` (what every client gets), `src/annotate-page.ts` (the Labels pages).

## Decided

- **Lexicons first, under `ai.languid.annotate.*`** (Cameron, 2026-12-14). Not "label": `com.atproto.label` means moderation labels.
- **Three records, all in the agent's holdout space**, which only the owner can read. Never a public repo.
  - `ai.languid.annotate.task`: name, `itemKind` (`reply` or `pair`), `questions` (`passFail` with `allowNa`, or `pick` for A/B/tie; a question may name one of the agent's checks), `source` (`replies` or `import`), `count`, `sources`, `labelers` (owner by default, kept for invited members later). Written last, after every item, so a task never exists half made.
  - `ai.languid.annotate.item`: the task's record key, the context (message, who wrote it, up to three earlier turns, channel) and one candidate (a reply) or two (a pair), each with its text, the calls on the way and its source.
  - `ai.languid.annotate.answer`: one record per item and labeler (the key is a hash of task, item and labeler), the values by question id, a note. Answering again replaces it.
- **References are record keys in the same space**, not at-uris: a task's items and answers never leave it.
- **One question per screen** (Cameron, 2026-12-16: "a screen that has one question with the actual things, and then I click next"): a step is one question about one item; an answer button saves and moves to the next step; reopening resumes at the first unanswered step. An item's answers from one labeler stay one record, merged as questions are answered.
- **Sources are hidden while labeling** when a task's candidates come from more than one source (blind rating). Export shows them.
- **Thin clients.** The service decides the questions, the next item, what's hidden and what answers mean; the Labels page, the CLI and XRPC (`ai.languid.annotate.listTasks`, `createTask`, `getItem`, `putAnswer`, `exportTasks`, `deleteTask`) only show and relay. Owner only, behind the Training gate.
- **A task asks the agent's judge checks by default** (`checkQuestions`): `grounded` and each `eval:<grader>`. Given questions are pass/fail and validate nothing.

## Consumers

- **Judge validation** (built). `validateChecks` takes the owner's pass/fail answers on reply items (`labeledMoments`): a pass is a known-good moment for that check alone, a fail a known-bad one, and the judge's agreement with them is kept per check as `labels: [agreed, of]`. The usual bar applies: a check counts only at 90% or better on good and on bad. The answers' digest is in the validation's version key, so new answers validate again. Running the judge stays behind the existing validate step.
- **Held-out cases, preference pairs, corrections**: not built. Pair tasks with a `pick` are the shape preference data needs; an item's `ref` ties it back to its episode.

## Not decided

- Inviting other labelers (members of the agent's space) and how their answers count against the owner's.
- Trajectory items (an ATIF record as context). `itemKind` and the item's `context` leave room for a ref.
