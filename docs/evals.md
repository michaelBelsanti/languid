# Evals

Draft. The lexicons are in `lexicons/ai.languid.eval.*`, the first cases in `evals/cases/`, and the runner in `src/evals.ts` (`languid eval`, and `just eval <provider/model>` on the dev stack). `languid admin publish-lexicon eval` publishes the lexicons from the owner's account (resolved through `_lexicon.eval.languid.ai`); that has to happen before any case goes in a public repo.

An eval checks what an agent does, not how the code behaves: given these records and these messages, does the agent end up where it should? Everything an agent does is already a record (messages, tool calls, script calls, blocks), so the run is its own evidence, and cases and results are records too.

Evals are part of the agent, as a machine's rubric, cases and runs are part of the machine. An agent's cases, runs and results are collections in its own space, and a trial tests the agent as it is: its system prompt, policy, model and blocks, not a generic new agent.

## Records

- **`ai.languid.eval.case`**: seed records, then steps. A step is one or more user turns, then checks. A step can start a new thread, so the agent has only its records to go on, which is how cross-session memory is tested. Rkey is a slug (`pin-block`).
- **`ai.languid.eval.suite`**: a named, versioned set of cases, each pinned by CID, plus held-out cases, default trials, and what counts as passing. Editing a case means a new suite version.
- **`ai.languid.eval.run`**: one invocation of the runner: the target (harness commit, model, a hash of the tool definitions, judge), the suite or cases, trials per case, and when it ends, a summary (pass^k, pass@k, mean). Written as `running` at the start, so an interrupted run is visible and its missing trials count as failed.
- **`ai.languid.eval.result`**: one trial of one case. It points at its run by URI (the run is updated when it ends, so not by CID, the way replies point at their root), and records the config CID after seeding, the status, and a verdict per check with short evidence. Failed, timed-out and errored trials are written too. Limits keep it well under the record size limit; the full run goes in the trajectory blob.
- **`ai.languid.eval.defs`**: the shared parts: space refs, seed records, steps, checks, typed expected values, the target, check results.

References to public records use `com.atproto.repo.strongRef`. Private ones use `defs#spaceRef`, which has the same shape: a space record's URI (`at://<authority>/space/<type>/<key>/…`) isn't a valid `at-uri`, so a strong ref can't hold it. A suite's cases are a union of the two.

General cases can also go in a public repo, for anyone to add to their own agents. Cases built from a real conversation stay private: the runner must refuse to publish a case whose seed came from one. Publishing a result is a separate step.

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

```sh
languid eval add <agent> <case.json | dir>…     # cases into the agent's space, keyed by file name
languid eval run <agent> [case…] [--trials 3] [--model provider/id] [--judge provider/id]
languid eval list <agent>                        # its cases and recent runs
```

`eval run` writes a run record (`running`) in the agent's space, then for each trial of each case:

1. **Forks the agent** into a scratch space under the same owner, `<agent>.eval.<run>-<case>-<trial>`, with the same members, copying its config, blocks and tool definitions. No account or DID is made. Conversations, results and computers are not copied, so a trial starts with no history and can't reach a real computer.
2. **Seeds** the case's records over the fork, and with `--model` switches the fork's model (the agent's own is untouched).
3. **Runs each step's turns** through the harness, and grades the step's checks (above). Tools that need approval are denied, since there's no one to ask. A step past `limits.seconds` or `limits.toolCalls` is stopped and the trial ends as `timeout`.
4. **Writes a result record** in the agent's space, pointing at the case by space ref (URI and CID), and **deletes the scratch space** (the agent's records in it, then the space).

Last it updates the run with its summary. The command prints a line per trial and pass^k, pass@k and the mean, and exits 1 unless every trial passed. Checks with scores (scripts, judges) pass at 0.5 or more. Evals run as the installation owner, the authority of the agent's space, so for now only for the installation owner's agents.

On the dev stack, `just eval <provider/model> [--trials n] [case.json | dir…]` (`scripts/eval.ts`) does the same within one standing agent, `evals`, made on first use with its state in `.dev/evals`, so repeated runs make no new accounts. See its runs with `LANGUID_HOME=.dev/evals node src/cli.ts eval list evals`.

The agent can read its own cases and results with getRecord, as it can any record in its space. A trial runs in a fork without them, so it can't read the case it's being tested on.

Next: grading an agent's real exchanges with the same checks, as machine's `/score` does; suites with held-out cases; `model-check` as a case (it needs a computer in the fork); ATIF export of the trajectory.

## Borrowed

- **tau-bench**: grade the final state, not the transcript; `pass^k`.
- **Letta Evals**: a check reads one thing (a block, a tool call, the reply) and grades it; multi-turn inputs; non-zero exit when the suite fails, for CI.
- **Harbor**: self-contained, versioned tasks pinned by content; multi-step tasks where a failed step stops the run; missing results count as failures; ATIF trajectories.
- **Inspect**: unscored is distinct from 0; scorers read the final state; repeated trials with reducers and standard errors.
- **Machine**: per-criterion graders (checks and judges) with reasons, near-miss cases, holdout cases, and its own review's warning that weighted scores mustn't outweigh a failed gate.

Left out for now: simulated users, optimizers and training. Harbor already covers general capability benchmarks, and pi is one of its integrated agents. languid's evals cover what's specific to languid: pinning and reading, memory across threads, policy, approvals.
