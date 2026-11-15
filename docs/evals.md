# Evals

Draft. The lexicons are in `lexicons/ai.languid.eval.*` and the first cases in `evals/cases/`. The runner doesn't exist yet. `languid admin publish-lexicon eval` publishes the lexicons from the owner's account (resolved through `_lexicon.eval.languid.ai`); that has to happen before any case goes in a public repo.

An eval checks what an agent does, not how the code behaves: given these records and these messages, does the agent end up where it should? Everything an agent does is already a record (messages, tool calls, script calls, blocks), so the run is its own evidence, and cases and results are records too.

## Records

- **`ai.languid.eval.case`**: seed records, then steps. A step is one or more user turns, then checks. A step can start a new thread, so the agent has only its records to go on, which is how cross-session memory is tested. Rkey is a slug (`pin-block`).
- **`ai.languid.eval.suite`**: a named, versioned set of cases, each pinned by CID, plus held-out cases, default trials, and what counts as passing. Editing a case means a new suite version.
- **`ai.languid.eval.run`**: one invocation of the runner: the target (harness commit, model, a hash of the tool definitions, judge), the suite or cases, trials per case, and when it ends, a summary (pass^k, pass@k, mean). Written as `running` at the start, so an interrupted run is visible and its missing trials count as failed.
- **`ai.languid.eval.result`**: one trial of one case. It points at its run by URI (the run is updated when it ends, so not by CID, the way replies point at their root), and records the config CID after seeding, the status, and a verdict per check with short evidence. Failed, timed-out and errored trials are written too. Limits keep it well under the record size limit; the full run goes in the trajectory blob.
- **`ai.languid.eval.defs`**: the shared parts: space refs, seed records, steps, checks, typed expected values, the target, check results.

References to public records use `com.atproto.repo.strongRef`. Private ones use `defs#spaceRef`, which has the same shape: a space record's URI (`at://<authority>/space/<type>/<key>/…`) isn't a valid `at-uri`, so a strong ref can't hold it. A suite's cases are a union of the two.

General cases go in a public repo, so anyone can run them against their own agent. Cases built from a real conversation stay in a private space: the runner must refuse to publish a case whose seed came from one. Results go to the runner's own space; publishing one is a separate step.

## Checks

Four kinds, cheapest first:

| grader | checks | example |
| --- | --- | --- |
| `recordCheck` | a field of a record after the step (end state, as tau-bench grades) | `notes` `/pinned` equals `boolValue true`; `/value` unchanged |
| `callCheck` | how often a tool or method was called, with matching arguments | `block_pin` called at most 0 times |
| `scriptCheck` | anything else, as JavaScript in the xrpc sandbox, read-only | some block mentions Point Pinos; the reply quotes the last line |
| `judgeCheck` | an LLM judge with a rubric, for what code can't decide | |

Rules:

- **Gates can't be outweighed.** A check is a gate unless it's marked `advisory`. A trial passes only if it completed and every gate check passed. Advisory checks are scored and averaged by weight. The flag defaults to false, because lexicon defaults are only hints: a reader that ignores them must still treat a check as a gate.
- **Unscored isn't failed.** A grader that can't decide (a script threw, the judge errored) gives `unscored`. It doesn't count as a pass, and it's reported apart from failures, so a broken grader doesn't look like a bad agent.
- **A failed gate skips later steps.** They're recorded as `skipped`.
- **Reliability is `pass^k`** (`passAll`). A case counts only if every trial passed. `pass@k` (`passAny`) and the mean are there too, but an agent someone uses every day has to work every time.
- **Scores are integers from 0 to 1000**, since lexicons have no floats. Expected values are typed (`boolValue`, `intValue`, `stringValue`, `objectValue`), so a validator checks them too.
- **Judges never use the model under test.**
- **Scripts are code from whoever wrote the case.** They run read-only over the throwaway space, but the runner runs `scriptCheck`s only from cases its user chose to trust (their own, or ones they opted into).

## Runs

Planned shape: `languid eval <case or suite URI, or file…> --model <provider/model> --trials <n>`. It writes a run record, then for each trial creates a throwaway agent, as `scripts/model-check.ts` does, writes the seed records, runs each step through the service, runs the checks, writes a result record, and deletes the agent. Last it writes the run's summary. The raw run records live only in the throwaway space; the result keeps excerpts as evidence. A run can also export the trajectory as ATIF, so tools that read Harbor trajectories can read it.

## Borrowed

- **tau-bench**: grade the final state, not the transcript; `pass^k`.
- **Letta Evals**: a check reads one thing (a block, a tool call, the reply) and grades it; multi-turn inputs; non-zero exit when the suite fails, for CI.
- **Harbor**: self-contained, versioned tasks pinned by content; multi-step tasks where a failed step stops the run; missing results count as failures; ATIF trajectories.
- **Inspect**: unscored is distinct from 0; scorers read the final state; repeated trials with reducers and standard errors.
- **Machine**: per-criterion graders (checks and judges) with reasons, near-miss cases, holdout cases, and its own review's warning that weighted scores mustn't outweigh a failed gate.

Left out for now: simulated users, optimizers and training. Harbor already covers general capability benchmarks, and pi is one of its integrated agents. languid's evals cover what's specific to languid: pinning and reading, memory across threads, policy, approvals.
