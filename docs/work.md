# Work items

An agent's work is carried forward in small steps. Any worker that can read the agent's space and
write back can take one: the hosted service, an owner's computer, a worker on Modal. This page is
the contract those workers share. The design and its reasons are in [decisions.md](decisions.md)
(work items, leases) and [economics.md](economics.md).

## Which threads aren't done

`unfinished(records)` in `src/work.ts` names every thread with work left. It reads only the agent's
records, so it gives the same answer against any PDS that hosts the space. Nothing records a status.
Over the thread's messages since its latest summary, skipping failed replies:

| Kind | The thread's last message is | Next step |
| --- | --- | --- |
| `user` | a user message | a model call |
| `results` | a reply whose calls all have results | a model call |
| `approved` | a reply with a call the owner said yes or no to, not yet run | run or decline the call |
| `calls` | a reply with calls that have no result and no ask (or an expired one) | run them, or close them as interrupted |
| `parked` | a reply with calls waiting on the owner's answer | nothing until the owner answers |
| `wakeup` | none, or a finished reply, and a wakeup no reply names | a routine or schedule run |

The moves between these kinds, each caused by one record write, are the table in `src/run-lifecycle.ts` (`TRANSITIONS`), drawn as a statechart at `/admin/lifecycle` with a thread's records replayed through it. `test/run-lifecycle.property.test.ts` drives random histories (restarts, expiring asks, failed replies, wakeups, worker leases, repeated tool failures) through `unfinished()` and fails on a move the table lacks; change the table and the rule together.

Each verdict carries its `head`, the newest record it rests on. A newer record means it must be
worked out again. Routine and schedule runs have latency `soon`; everything else is `now`.

## Who resumes a thread

`threadDriver()` in `src/server.ts` is the one answer, everywhere a run starts, is noted for pick-up or
is resumed after a restart. It goes by what the records say is unfinished, not by the kind of thread:
a wakeup whose run hasn't finished is the routine's (the wakeup tick resumes it), an undelivered task
is the task driver's, a subagent's thread is its task's, and everything else is the owner's chat
(its chat intent resumes it). A routine thread whose run has finished is the owner's to chat in.

## One step

`advance()` in `src/step.ts` takes a thread's compiled context and makes at most one model call. It
returns the reply to write and what comes next (`done`, `continue` when the reply called tools, or
`deferred` when the lane answers later). It writes nothing and waits on nothing. Every run on the service steps through it: chat turns and task threads (`ThreadTurn` in `src/harness.ts`, latency `now`), routine runs and old schedule wakeups (latency `soon`). Chat passes an `onEvent` callback so text and thinking deltas stream to the page; a failed call comes back as a `StepError` carrying the failed reply, which chat records.

## Lanes

A lane is a source of inference with a price. A step uses the cheapest lane that serves its model
within the price cap: the model's list price plus Languid's 5% markup. No lane ever charges more.

- **`direct`**: the model's own provider at the cap. It serves every model and every step.
- **`sail-flex`** (`src/flex-lane.ts`): Sail Research's flex speed. It serves only steps with latency `whenever`: a
  Slow turn (`src/speed.ts`; the speed saved with the thread's model, `thread.model.speed`, else the agent's
  `config.speed`), chat or routine alike. Task threads always run Fast. It serves a model someone runs at flex for the
  owner (`flexClient` in `server.ts`): a `sail` model on the owner's own Sail key (Sail bills them; nothing is held or
  charged here), or one of Languid's Slow picks (`SLOW_HOUSE` in `src/owners.ts`: GLM 5.3) on Languid's key
  (`SAIL_API_KEY`), at Sail's flex list price plus 5%.

### Deferred steps

The flex lane answers later. Its first call submits a background Responses call (the transcript and tools, through
pi's Responses converters) with an Idempotency-Key from the agent, thread and step, holds credit for its worst case
(none on the owner's own key),
writes a pointer to `state.flexSteps` (owner, agent, thread, step, Sail's id, the credit held; never the prompt or
answer) and returns a `deferred` message. `ThreadTurn` writes nothing for it and ends the run (outcome done, the run
record marked `flexible` and `deferred`). The thread stays unfinished: a routine's wakeup has no reply naming it; a
chat's message has no answer, and its chat intent is kept (the run reports `waiting`, which the page shows as
"Waiting for compute" with a Slow tag, and asks `/tasks` now and then until a run starts).

- **Waiting.** The wakeup sweep skips a thread with a flexible step not yet `ready`.
- **Reconciler.** The Sail loop in `server.ts` (`reconcileFlexSteps`, every minute) asks Sail about each step and marks
  it `ready` when Sail is done, has failed or cancelled it, or has forgotten it. A step Sail still has queued just
  waits: there is no deadline.
- **Taking the answer.** The sweep runs a routine's thread again, and the reconciler picks a chat up as after a restart
  (`recoverChat`); the same step (same message count) reaches the lane, which
  fetches the answer from Sail, drops the pointer (releasing the credit), and returns the reply (text, reasoning and
  function calls as tool calls) priced at Sail's flex list price. It's billed through the same meter as any call and
  written as a normal step (lane `sail-flex` in its context). Tool calls run and the loop goes on, the next step
  going to Sail again.
- **Never Fast** (Cameron, 2026-12-11). A Slow step never moves to `direct`. One Sail failed, cancelled or lost (404) is
  sent to Sail again under a new Idempotency-Key, `FLEX_TRIES` (3) times in all, each try on a later reconciler pass.
  After that, or when Sail refuses the submit, the step ends as a failed reply the owner sees and can retry. Nothing is
  charged for failed tries.
- **Orphans.** A ready step no run took within 30 minutes (the agent went back to Now, or was deleted) is billed from
  Sail's usage and dropped.
- **Restarts.** Everything is in `state.json` and at Sail, so a restart or deploy at any point goes on: a step asked
  again before Sail is done is deferred again, never submitted twice.

## Leases

`src/leases.ts`: the service leases an item to one worker at a time, in memory. A lapsed lease frees
the item. Completing is refused if the lease lapsed or the thread's head moved (a new message came),
and the item runs again. That's safe for model steps, whose output is written only when they finish.
Tool calls stay at-most-once.

## Remote steps

`src/remote-steps.ts` lets the service hand a step's model call to a worker on Modal instead of making
it in its own process. Every agent step goes: chat turns, task threads and subagents (latency `now`),
Routine runs and schedule wakeups (`soon`), and compaction and thread titles, and the model calls of
evals and episode scoring (replays and judges). The inference API stays in-process. Everything around the call stays on the service: it compiles the
transcript, resolves the provider's auth for that one request (an owner's key or ChatGPT sign-in
leaves only as that request's credentials), runs every wrapper of the call (metering, strict tools)
and writes the reply. Tool calls never go to these workers.

- **Claim and complete.** The worker (`src/step-worker.ts`) long-polls `ai.languid.step.claim`, which
  leases the oldest waiting step to it (`src/leases.ts`), runs `advance()` on it and posts the reply to
  `ai.languid.step.complete`. All three calls take the worker's own token as a bearer: the service signs one with `LANGUID_STEP_SECRET` for each worker it spawns and passes it as the spawn's argument (`src/worker-token.ts`). It names the kind (step or job) and expires 35 minutes on, a little past the longest a worker runs; the secret itself never leaves the service (decided 2026-12-15, after a review found one static secret on Modal handed out every model key).
- **Streaming.** A `now` step's events (text and thinking deltas, without the running message) go back
  in batches every 100 ms on `ai.languid.step.events`, so chat streams as before. When the owner
  stops a reply, the service drops the lease, the next batch is refused and the worker stops the call.
- **No cold starts for chat.** A `now` step goes to a worker only when one is already polling for work.
  Otherwise it runs in-process and a worker is started for the steps after it (the rest of the turn's
  tool loop, the next message). A `soon` step waits for a worker.
- **Scale to zero.** The service spawns a worker (`infra/modal/steps.py`, app `languid-steps`) when a
  step is waiting and no worker has room. A worker runs up to 16 steps at once and exits after two idle
  minutes, so a conversation keeps one between messages. Nothing is kept warm beyond that.
- **Fallback.** A step no worker claims within 45 seconds, whose worker lapsed (10 minutes), or whose
  worker couldn't run it, runs in-process as before; a `now` step waits at most 5 seconds. A late reply is
  refused. A streamed step that fails partway is recorded as a failed reply rather than run again, so
  its text isn't said twice. If a worker fails to start, or one was started and never polled, steps run
  in-process for five minutes without waiting.
- **Switch.** Off unless `LANGUID_REMOTE_STEPS=modal`, `LANGUID_STEP_SECRET` and the Modal token are set
  on the host. Unset `LANGUID_REMOTE_STEPS` to go back to in-process steps.

## Remote jobs

`src/remote-jobs.ts` moves eval trials and episode replays off the service, which used to run them in its own
process against a scratch space on the PDS (2026-12-10: three Standards trials took 92% of the host's shared CPU).

- **Only in memory** (Cameron, 2026-12-10: "evals are JUST EVALS", after trials run on the service with Void's own
  session posted to Bluesky). Every trial, on a worker or on the service (`memoryTrial`, the Standards learning
  replay, the factory), runs on `MemorySpace`; `runTrial` refuses a harness with any other session, and on the
  hosted service always. A trial's store never writes state.json. Its reads outside its space are queries only
  (`trialReadAllowed`), sent as GETs.
- **Kinds.** `trial` is one eval case (`runTrial`), `score` one replay of one episode (`runEpisode`), `reply` a
  trainer's rollout scored against one episode (`ai.languid.train.scoreReply`: the host keeps the agent's episodes and
  checks two minutes and sends one episode). A worker runs 3 trials and 16 light jobs (`score`, `reply`) at once, so
  rewards never wait behind trials. A `reply` waits 20 seconds for a worker (a trainer is waiting), then runs on the
  host after at most 30 seconds of `cpuRoom()`. `fetch` is one web page read as text (`web_fetch`, `ai.languid.web.fetch`): the tool call is allowed on the service first, and it goes to a worker only when one is already polling (no cold start for someone waiting), else it runs on the service as before. Model steps keep their own queue above.
- **In memory.** The worker (`src/job-worker.ts`) runs the service's own Harness on `MemorySpace`
  (`src/memory-space.ts`): the agent's config, blocks, tool definitions and Machines as the fork would have them,
  and everything the trial writes. Nothing reaches a PDS: no scratch space is made. It answers the
  `com.atproto.space.*` methods for the trial's own space only; any other procedure (a post, a write to another
  repo or space) is refused, and any other query goes back to the service.
- **Leases.** `ai.languid.job.claim` leases the oldest job of the kinds asked for and returns a token: an HMAC over
  the job id, agent, space and expiry, keyed by `LANGUID_STEP_SECRET`. It dies with the lease (finished, failed or
  lapsed after 30 minutes). Queue rows are pointers and the job's payload; no credentials and no password.
- **Calls back.** `ai.languid.job.call` with the token: `model` (one model call through the service's own Models,
  looked up by provider and id, so auth, credit checks, metering and remote steps apply as they do in-process; the
  worker's endpoint, keys and headers are dropped), `judge` (a decision judge's answers), `read` (a query the
  agent could make, never a space or a service method), `retry` (a rate limit, which slows the run's other
  trials). A call not done in 20 seconds answers `{ pending }`, and the worker asks again with `wait`.
- **Results.** `ai.languid.job.complete` posts the trial outcome (checks, transcript, trajectory) or the replay
  result. The service checks its shape and writes the eval result and its trajectory blob, as before.
- **Fallback.** A job no worker claims in 3 minutes, whose worker lapsed or failed, runs in-process after
  `cpuRoom()`. A failed worker start sends jobs in-process for five minutes.
- **Switch.** On with remote steps (`LANGUID_REMOTE_STEPS=modal`); `LANGUID_REMOTE_JOBS=off` keeps them in-process.
  Workers: `infra/modal/jobs.py` (app `languid-jobs`, 0.5 CPU, 1 GiB, at most 3 containers, one minute idle),
  `modal deploy infra/modal/jobs.py`, smoke with `modal run infra/modal/jobs.py::smoke`.

## Index

`src/work-index.ts` keeps, per agent, which threads are unfinished and how far the service has read the
space's op log. It lives in `work-index.sqlite` next to `state.json`.

- **Stored:** space URI, the member repo's DID, the synced rev and when it was last checked; per
  unfinished thread its rkey, kind, head rkey, latency and when that verdict last changed.
- **Never stored:** record values, text, titles, config, prompts or anything else from inside a record.
- **Derived:** every row comes from the PDS and is rebuilt from it. Deleting the file is safe: the next
  tick lists each history once and starts again. A file that won't open is replaced.
- **Purged:** a space's rows go when its agent is deleted, when a read says the space is gone, and in
  the hourly sweep for any space no current agent uses (a migrated or purged agent).

The wakeup tick uses it to repair a harness's cache cheaply. Every `FULL_LIST_MS` it reads the op log
(`com.atproto.space.listRepoOps`, without values) since the stored rev. No ops: nothing else is read.
Some ops: only created or changed messages and threads are fetched with `getRecord` and added where the
harness lacks them; a delete needs nothing, since a listing only ever adds. The rev moves only once the
harness took the records in (not when a deletion made the listing stale). With no rev yet, an op-log
error, or more than `OPLOG_MAX_FETCH` changed records, it lists the whole history as before and takes
the rev from `getLatestCommit`, read first. Fallbacks are logged as ops events of kind `work-index`,
with counts only. After each tick the agent's `unfinished()` verdicts are written, when its records
changed or ten minutes passed.
