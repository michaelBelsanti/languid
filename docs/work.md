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
| `wakeup` | none, or a finished reply, and a wakeup no reply names | a Machine or schedule run |

Each verdict carries its `head`, the newest record it rests on. A newer record means it must be
worked out again. Machine and schedule runs have latency `soon`; everything else is `now`.

## Who resumes a thread

`threadDriver()` in `src/server.ts` is the one answer, everywhere a run starts, is noted for pick-up or
is resumed after a restart. It goes by what the records say is unfinished, not by the kind of thread:
a wakeup whose run hasn't finished is the Machine's (the wakeup tick resumes it), an undelivered task
is the task driver's, a subagent's thread is its task's, and everything else is the owner's chat
(its chat intent resumes it). A Machine thread whose run has finished is the owner's to chat in.

## One step

`advance()` in `src/step.ts` takes a thread's compiled context and makes at most one model call. It
returns the reply to write and what comes next (`done`, `continue` when the reply called tools, or
`deferred` when the lane answers later). It writes nothing and waits on nothing. Every run on the service steps through it: chat turns and task threads (`ThreadTurn` in `src/harness.ts`, latency `now`), Machine runs and old schedule wakeups (latency `soon`). Chat passes an `onEvent` callback so text and thinking deltas stream to the page; a failed call comes back as a `StepError` carrying the failed reply, which chat records.

## Lanes

A lane is a source of inference with a price. A step uses the cheapest lane that serves its model
within the price cap: the model's list price plus Languid's 5% markup. No lane ever charges more.
Today there is one lane, `direct`, the model's own provider at the cap.

## Leases

`src/leases.ts`: the service leases an item to one worker at a time, in memory. A lapsed lease frees
the item. Completing is refused if the lease lapsed or the thread's head moved (a new message came),
and the item runs again. That's safe for model steps, whose output is written only when they finish.
Tool calls stay at-most-once.

## Remote steps

`src/remote-steps.ts` lets the service hand a step's model call to a worker on Modal instead of making
it in its own process. Every agent step goes: chat turns, task threads and subagents (latency `now`),
Machine runs and schedule wakeups (`soon`), and compaction and thread titles. The inference API and
judge calls in evals stay in-process. Everything around the call stays on the service: it compiles the
transcript, resolves the provider's auth for that one request (an owner's key or ChatGPT sign-in
leaves only as that request's credentials), runs every wrapper of the call (metering, strict tools)
and writes the reply. Tool calls never go to these workers.

- **Claim and complete.** The worker (`src/step-worker.ts`) long-polls `ai.languid.step.claim`, which
  leases the oldest waiting step to it (`src/leases.ts`), runs `advance()` on it and posts the reply to
  `ai.languid.step.complete`. All three calls take the shared `LANGUID_STEP_SECRET` as a bearer token.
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
