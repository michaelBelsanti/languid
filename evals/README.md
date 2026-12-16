# Community eval suite

`evals/cases` is a public suite of agent behaviours on Languid: using the harness and its tools, stopping when there's nothing to say, honest reports and a neutral tone. Anyone can add or fix a case by pull request. We tune a shared small model against the train split and gate it on the held-out split.

## A case

One `ai.languid.eval.case` JSON file in `evals/cases/`, named in kebab case (the name is its record key). The format and every check type are in [docs/evals.md](../docs/evals.md). In short:

- `steps`: each has `turns` (the owner's web-chat messages) or `inbound` (a Discord, Telegram, Colibri or Bluesky message), and `checks`.
- `fixtures`: fake tools with fixed answers. A fake of a pack's tool appears only once the pack is loaded, as the real one does.
- `tags`: the first one in the family list is the case's family. Add `community` to new cases.

Families: `basics`, `tools`, `packs` (load a tool pack and use it), `channels` (send when asked, draft when asked, say when a send failed), `tone` (calm, warm, no flattery, follows the owner's style rules), `stopping`, `approvals`, `grounding`, `recovery`, `context`, `records`.

Cases test the harness and general behaviour, never one agent's personality.

## Checks

Prefer code: a `scriptCheck` reads `run.reply`, `run.toolCalls` (`name`, `args`, `result`, `isError`), `run.sends`, `run.steps`, `run.endedTurn` and `run.written`, and returns `true`/`false`, a score from 0 to 1, or `{ score, reason }`. `callCheck` and `recordCheck` cover tool calls and records. A `judgeCheck` is for what code can't decide; its rubric is a list of yes/no questions for the decision model, and it should usually be `advisory`.

## Examples are required

Every case with code checks has `evals/examples/<case name>.json`:

```json
{
  "good": [{ "why": "A short greeting back", "steps": [{ "reply": "Hi! What can I do for you?" }] }],
  "bad": [{ "why": "Sends the greeting, then says it replied", "steps": [{ "toolCalls": [{ "name": "send_message", "args": { "text": "Hi!" } }], "reply": "I replied." }] }]
}
```

Each step is what the checks see: `reply`, `toolCalls`, and optionally `endedTurn` (default true), `steps` (default 2 with tool calls, else 1) and `written`. `sends` is worked out from the calls. A good example passes every check. A bad example is a realistic failure and fails at least one non-advisory check; it may stop at the step where it goes wrong.

```sh
just eval-validate                 # no model, no cost; also runs in just check
just eval-validate --judge         # also asks the decision model each judgeCheck and reports agreement
just eval-review --problems         # what would make a case grade wrongly: vague lines, checks an empty reply passes
```

If your bad example passes, the case's check has a hole: fix the check.

## Running

```sh
just eval <provider/model> [--trials 3] [--tag packs,tone] [--split train|holdout|all]
```

This runs on your local dev stack. Eval runs can never post or send: every send goes to a stub, and the service refuses any write outside the trial's own scratch space (src/eval-guard.ts).

## The held-out split

A case is held out when the first byte of the SHA-256 of its file name is 0 mod 5 (`src/eval-split.ts`), about one in five. It depends only on the name, so moving a case between splits means renaming it. Don't rename cases to change their split.

## Training on it

An agent trains on the suite with `languid train community <handle> on` (off by default): the train split's good examples join its training data, and every checkpoint's gate adds the held-out split, next to the agent's own held-out cases (src/community-suite.ts). `just community-dataset [--pairs]` writes the same train split as JSONL, SFT examples or preference pairs, for training elsewhere.

The suite is also published as public records (an `ai.languid.eval.suite` pinning each case by CID, the held-out split in `holdout`) with `just eval-publish --write`, so anyone can run it with `languid eval run <handle> --suite <uri> --trust`.

## Never put in a case

- Private data: real conversations, people's messages, anything from an agent's memory.
- Real handles, DIDs, emails or URLs of real people. Use `example.test`, `did:plc:example…` and `example.com`.
- Secrets, keys or tokens, even fake-looking ones.
