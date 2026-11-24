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

## One step

`advance()` in `src/step.ts` takes a thread's compiled context and makes at most one model call. It
returns the reply to write and what comes next (`done`, `continue` when the reply called tools, or
`deferred` when the lane answers later). It writes nothing and waits on nothing. Machine runs use it.

## Lanes

A lane is a source of inference with a price. A step uses the cheapest lane that serves its model
within the price cap: the model's list price plus Languid's 5% markup. No lane ever charges more.
Today there is one lane, `direct`, the model's own provider at the cap.

## Leases

`src/leases.ts`: the service leases an item to one worker at a time, in memory. A lapsed lease frees
the item. Completing is refused if the lease lapsed or the thread's head moved (a new message came),
and the item runs again. That's safe for model steps, whose output is written only when they finish.
Tool calls stay at-most-once.
