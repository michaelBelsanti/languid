# Importing outside eval packs

A design for bringing outside eval packs and their graders into Languid, so that agents can be evaluated and trained on real tasks with tested graders instead of cases they invent themselves. Cameron asked for it on 2026-12-12: "almost an importer or a translator between any external eval provider or any external grader provider and whatever goes into Languid". Two adapters have shipped: Hugging Face datasets with deterministic answers, and Julia coding packs graded by running the code (`execCheck`). [evals.md](evals.md#imported-packs) explains how to use it. This page covers the survey, the mapping, the interface and the order for the adapters that come next.

**Why.** An audit found the checks agents write for themselves are weak: their fix gates are synthetic-only and their judge is uncalibrated. The pitch "be good at X" (Julia, say) needs real tasks with graders other people have already tested. Packs supply those.

## 1. The sources (surveyed 2026-12-12)

| Source | Format | License (framework / data) | Graders | Turns / tools | Fetch | Fit |
| --- | --- | --- | --- | --- | --- | --- |
| **Hugging Face datasets** | Rows of any public dataset, served as JSON by the dataset viewer. Every dataset is also converted to parquet. | Per dataset, from the card's `license` | None: data only. The recipe supplies the grader. | Any | `datasets-server.huggingface.co/rows?dataset&config&split&offset&length≤100`; `huggingface.co/api/datasets/{id}` for license, revision (`sha`) and `gated`. No account for public sets. | **Shipped.** This is the backbone: most other frameworks load their data from here. |
| **lm-evaluation-harness** (EleutherAI) | YAML tasks: `dataset_path` (an HF id), Jinja `doc_to_text` / `doc_to_target`, `metric_list` (exact match with `ignore_case`, `regexes_to_ignore`), and `filter_list` (regex, take first). | MIT; data per HF set | Exact match after regex filters, log-likelihood multiple choice, some code execution | Mostly single-turn | Raw YAML from GitHub, rows from HF | Pure-Jinja YAML maps almost 1:1 onto a recipe: prompt plus `answerCheck` with `regex`. Skip `!function` tasks (Python) and log-likelihood tasks (no reply to grade). |
| **Inspect / inspect_evals** (UK AISI) | Python `@task` returning `Task(dataset, solver, scorer)`. Data comes mostly from HF, CSV or JSON. | MIT / MIT; data per set | `exact`, `includes`, `match`, `pattern`, `answer`, `choice`, `f1`, `math`, `model_graded_qa` / `fact`, and custom scorers calling `sandbox().exec()` | All, with Docker sandboxes | git / pip | Not a data format, but the best catalogue of grader logic. Its scorers map one to one onto `answerCheck` (`match` → `exact`, `includes` → `contains`, `pattern` → `regex`, `choice` → `choice`) and `judgeCheck`. Write recipes from its task files. |
| **Prime Intellect Environments Hub / verifiers** | Each environment is a Python package (`taskset.py`, `@vf.reward` functions). Data usually comes from HF at runtime. A public API lists about 2,100 environments. | verifiers MIT. The per-environment license field is often empty. | Python reward functions: exact, math-verify, judge, sandboxed execution, multi-turn environments | All | `api.primeintellect.ai/api/v1/environmentshub/` (list), `…/{owner}/{name}/@latest` (package URL) | The rubric is Python code and can't be read out without running it. Use the hub as a discovery index: find an environment's HF dataset and reward, then write a recipe. Running verifiers environments directly is a Python-sandbox adapter (§3, tier C). |
| **openai/simple-evals** | Python scripts that download CSV/JSONL | MIT | Regex then exact; a model grader (SimpleQA, HealthBench rubrics) | Single-turn | Hard-coded blob URLs | Deprecated since July 2025. It still hosts HealthBench (MIT, rubric points → `judgeCheck`), SimpleQA and BrowseComp. |
| **openai/evals** (old registry) | YAML registry pointing at JSONL samples (`{"input": [messages], "ideal": …}`) in Git LFS | Code MIT; data licenses vary per set (LICENSE.md) | `Match`, `Includes`, `FuzzyMatch`, model-graded | Mostly single-turn | git lfs | Closest to our format: chat input, ideal answer, match type. Quality is mixed and the project is unmaintained. Low effort per set, low priority. |
| **BFCL** v3/v4 (Berkeley) | JSONL: `question` (messages) and `function` (JSON-schema tools); `possible_answer` gives allowed values per argument | Apache-2.0 | AST check (function name, each argument within its allowed values), execution categories, multi-turn state, web search (needs SerpAPI) | Single, parallel and multiple calls; multi-turn | HF (v3) and GitHub raw (v4), no auth | **Static tool use.** One new check, "the call matches the allowed values", covers simple, parallel, multiple and live. Fixture tools give the model the pack's schemas. Multi-turn and web search come later. |
| **tau-bench / tau2-bench** (Sierra) | Python package per domain: database, tools, policy, tasks, LLM user simulator. tau2 has airline, retail, telecom, banking_knowledge and intake, in text and voice. | MIT | Final database state plus required actions | Multi-turn, tools, simulated user | git | A live environment. It needs the domain's tools emulated and a user simulator. Our `recordCheck` already borrows its idea (grade the final state). |
| **Terminal-Bench 2 / Harbor** | One directory per task: `task.toml`, `instruction.md`, `tests/test.sh` (pytest writes a reward), `solution/`. Harbor's registry lists 80 datasets in this one layout: SWE-bench Verified, LiveCodeBench, aider-polyglot, GPQA, USACO and more. | Apache-2.0. Files carry a "never in training corpora" canary. | Container pytest, reward 0/1 | Agentic shell | git, plus `harbor/registry.json` | One Harbor adapter covers 80 packs, but every task needs a container. `evals/rd-tasks` already uses Harbor's layout. **Eval-only** (canary). |
| **SWE-bench family** | HF rows: `problem_statement`, `patch`, `test_patch`, `FAIL_TO_PASS`, `PASS_TO_PASS`, graded in per-instance Docker images | Harness MIT. Verified has no data license tag; Multilingual and SWE-smith are MIT. | Docker test runs | Agentic | HF, or the Harbor registry | Needs Docker. SWE-smith (MIT, built for training) is the one to train on. Treat Verified as eval-only. |
| **Julia: MultiPL-E** | HF `nuprl/MultiPL-E`, `humaneval-jl` (159 rows) and `mbpp-jl`: a prompt to complete, and `@testset` tests | Card says MIT, but **the repo's license forbids using its contents as training data** (checked 2026-12-15: BSD-3-Clause with a machine learning restriction, clause 4) | Run the tests in Julia | Single-turn | HF | **Eval-only**, whatever the card says. |
| **Julia: McEval** | HF `Multilingual-Multimodal-NLP/McEval`, `generation/Julia.jsonl` (50): `instruction`, `canonical_solution`, `@assert` tests | CC-BY-SA-4.0 | Run the tests in Julia | Single-turn | HF raw file | Trainable: the solution is an SFT target and the tests are a reward. Share-alike applies to what we publish from it. |
| **Julia: Julia LLM Leaderboard** (svilupp), **HumanEval.jl** (01-ai) | TOML per case (`prompt`, `reference_solution`, `unit_tests`, `examples`); a Julia port of HumanEval with EvalPlus tests | MIT / MIT (checked 2026-12-15; HumanEval.jl wrote its own Julia prompts rather than taking MultiPL-E's) | Parse, run, unit tests and examples | Single-turn | git raw | Small (about 14 cases, and 164 for HumanEval.jl) but clean to train on. |
| **Others** | GPQA and HLE are gated with "don't redistribute" terms (eval-only, and not fetched). BIG-bench (Apache-2.0, archived, canary). HELM (a framework; source its datasets directly). LiveCodeBench (license unclear; eval-only). NVIDIA NeMo Evaluator and Gym (Apache-2.0, verifiers-like). GDPval (canary, human or judge graded). IFEval (Apache-2.0, instruction-following with code checks: a good later recipe). | | | | | |

## 2. Onto Languid's model

A Languid case is starting records, then steps (owner turns or inbound messages, with optional fixture tools), then checks. Checks are `recordCheck`, `callCheck`, `scriptCheck`, `judgeCheck`, and now `answerCheck`. An imported row needs one of three kinds of grader, depending on what it checks:

| Tier | What | Pack graders | Languid grader | Where it runs |
| --- | --- | --- | --- | --- |
| **A. Static answer** | A prompt and a known answer | exact, includes, regex, number, choice, math-verify (partly) | `answerCheck`: declarative, so no script, no trust and no model; it runs from public suites too | Anywhere a case runs, and in training as a pure function |
| **A′. Static rubric** | A prompt and criteria | model_graded, HealthBench rubrics | `judgeCheck`, with a list of yes/no criteria for the decision judge | Anywhere. It costs a judge call and needs calibration like every judge. |
| **A″. Static tool call** | A prompt, tool schemas and allowed calls | BFCL AST | `fixtures` with `mode: "only"` and the pack's schemas, plus a new `toolCallCheck` (name and allowed values per argument), or `callCheck` where it is enough | Anywhere |
| **B. Code execution** | A prompt, then tests run on the reply's code | MultiPL-E, McEval, HumanEval.jl, LiveCodeBench, Inspect `sandbox().exec()` | `execCheck` (**shipped**, Julia): language, setup, test code and a timeout. The reply's code blocks plus the tests run with no network; exit 0 and reaching the end of the tests passes (src/exec-check.ts). | The agent's connected computers, in the factory's sandbox (`sandbox-exec` / `bwrap`, src/confine.ts), through the runner's `exec_check` tool. Modal (a `julia:1.11` sandbox) only when `LANGUID_EXEC_MODAL=on`. Never on the host: its CPU baseline is shared, and the code is untrusted. **Modal costs money; ask first.** |
| **C. Live environment** | A world the agent acts in, a simulated user, a final state | tau2, Terminal-Bench / Harbor, SWE-bench, verifiers multi-turn | Task-shaped work, not a case: the factory's or rd-tasks' runner on a connected computer or a Modal sandbox, with the pack's own grader writing a reward. tau2's tools could become fixture `script` tools with `recordCheck`s on the final state. | Containers. Paid compute; ask first. |

Episodes (replays of the agent's own wakes) are not where imported packs go. Packs become cases, so they plug into what cases already feed: eval runs, the gate, training rollouts, the corpus export and `scoreReply`-style rewards.

## 3. The adapter interface

One shape for every source (`src/eval-import.ts`):

```ts
interface Recipe {                       // one pack (or one config of a pack)
  name, title, provider, dataset, config, split
  license: string                        // as the card declares it; checked on every import
  training: boolean                      // false: eval-only (every case held out, no SFT lines)
  family: string                         // the cases' family tag
  convert(row): Imported | undefined     // undefined skips a malformed or too-long row
}
interface Imported {
  prompt: string                         // the owner's turn, with how to give the answer
  checks: { id, description?, grader }[]
  reference: string                      // a reply that passes: the pack's own solution
  wrong: string                          // a realistic wrong reply that must fail
  tags?: string[]
}
```

A **source** fetches rows: `hfRows`, and later GitHub raw files, an lm-eval YAML or a Harbor registry entry. A **recipe** maps one row to a case. `buildPack` does the parts every source shares:

- **Provenance.** `source` on every case and in `pack.json`: provider, dataset, config, split, row, revision (the dataset's commit) and license.
- **Splits.** `auto` holds out a `test` split completely, uses a `train` split for training, and otherwise splits by a hash of the name (src/eval-split.ts).
- **Eval-only.** The recipe says so, or a canary turns up in the rows. Gated datasets aren't fetched.
- **Grader self-test.** The reference must pass and the wrong answer must fail, through the grader a trial uses (src/eval-examples.ts); a case that doesn't is dropped. This is calibration for free: every imported check is known to separate a right answer from a wrong one before anyone pays for a trial. Code checks run on the importing computer, confined.
- **Training data.** The train split's references become `sft.jsonl` (SFT targets). The cases themselves, added to an agent, are what rollouts sample, with the check as the reward for rejection sampling or RL. Held-out cases join the gate.

A pack's output is a directory of ordinary case files (`<split>/cases`, `<split>/examples`, `sft.jsonl`, `pack.json`), so `languid eval add`, `eval holdout add`, `just eval` and `just eval-validate` all work on it unchanged.

**Decided (Cameron, 2026-12-15):** adding packs stays a developer command (`just eval-import`) that writes files, for now: no Evals-page button and no service-side import job. When packs move into the UI, the thin-client rule says a button on the Evals page ("Add a pack") calls a service method that imports into the agent's repo and holdout as a durable job (§4, row 8).

## 4. Order and effort

Effort is agent-sessions of focused work, each including tests, docs and a What's new entry.

| # | Adapter | Value | Effort | Notes |
| --- | --- | --- | --- | --- |
| 1 | **HF static answers**: GSM8K, MMLU-Pro, ARC-Challenge | Math and knowledge with exact graders; proves the pipeline | **Done** (1 session) | `answerCheck`, provenance, splits, canary and gated guards, self-test, SFT lines |
| 2 | **Julia code packs**: McEval Julia (trainable), Julia LLM Leaderboard and HumanEval.jl (MIT), MultiPL-E Julia (eval-only) | Cameron's "be good at Julia" | **Done.** `execCheck`, the runner's `exec_check` tool (confined, with a `julia` presence check), the job worker's `exec` call, an opt-in Modal runner, and the four recipes (`mceval-julia`, `humaneval-jl`, `julia-leaderboard`, `multipl-e-julia`). | The Modal runner is built and off; it has not been run. Rollouts are graded on the agent's computers like any trial. |
| 3 | **BFCL static tool use** (simple, multiple, parallel, live; v3 from HF, v4 from GitHub) | Tool calling, the core of agent work, graded exactly | **1½ sessions.** `toolCallCheck` (allowed values per argument, order-free for parallel), fixtures from the pack's schemas, one recipe per category. | Apache-2.0. It is a benchmark, so train only on a hashed train split. |
| 4 | lm-eval YAML (pure Jinja only) as a generic recipe source | Hundreds of tasks without one recipe each | 1½ sessions | Needs a small Jinja subset; skip `!function`. |
| 5 | HealthBench and IFEval | Rubric (judge) and instruction-following | 1 session | The judge costs money per check; calibrate on the pack's own grades. |
| 6 | Harbor tasks (Terminal-Bench 2, SWE-bench Verified) as eval-only | Agentic, long-horizon | 3+ sessions | Containers on a computer or Modal (paid). Eval-only because of canaries. |
| 7 | tau2-bench domains | Multi-turn customer work with a simulated user | 3+ sessions | Fixture `script` tools for the domain database plus an LLM user (paid calls) |
| 8 | An "Add a pack" service method and Evals page button | Owners import without a checkout | 1 session | A durable job, per the async-first rule |

## 5. Decisions

Cameron, 2026-12-15:

- **Where imported code runs: both, a connected computer first.** The agent's connected computers, which need Julia installed; Modal is an opt-in fallback (`LANGUID_EXEC_MODAL=on`), and nothing runs on Modal without asking him first, since it is paid.
- **Packs stay a developer command for now.** No Evals-page button and no service-side import job.
- **Agents may be fine-tuned on benchmarks' training splits,** with the source recorded on every example (`source` on each case and SFT line). Test splits always stay held out (`--holdout auto` holds out a `test` split whole; eval-only packs, canaries and gated sets as before). Packs that come as one set with no splits (McEval, HumanEval.jl, the Julia LLM Leaderboard) hold out one in five by name and train on the rest.

**Not decided:** whether one-set coding packs should instead be held out whole, as benchmarks: HumanEval in particular is usually treated as test data.
