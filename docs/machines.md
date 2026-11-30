# Machines

A Machine is background work an owner sets up on one agent: a goal, a trigger, a model,
permissions and a daily run cap. Each firing runs the agent on the goal in a thread of its own.
The first templates are **Memory** (reviews a conversation once it goes quiet and updates
blocks with durable facts) and **Memory consolidator** (runs on a daily schedule to dedupe,
resolve contradictions, and tidy blocks across threads). Owners manage them on the agent's
Machines tab (`/agents/<name>/machines`).

Code: `src/machines.ts` (validation, permissions, firing helpers, migration, the worker),
`src/wakeups.ts` (materialization), `src/machines-page.ts` (the tab), `src/server.ts` (sweep, XRPC).

## Record

`ai.languid.machine` (lexicon in `lexicons/`), in the agent's space, TID key, no per-agent
count limit. Only the service writes it: for the owner, or for the agent through its own script
methods once the owner approves (see [Agents setting up Machines](#agents-setting-up-machines)).
The policy floor still refuses generic record writes to `ai.languid.*`.

| field | |
| --- | --- |
| `name` | 1-200 characters |
| `goal` | 1-8000 UTF-8 bytes |
| `trigger` | `threadSettled { quietMinutes }`, `schedule { startsAt, intervalSeconds? }`, `jobEnd` or `recordWritten { collection, match? }`. Absent: a template that never fires; Machines that extend it do |
| `extends` | `{ uri, cid? }`: the Machine it inherits from (see [Inheritance](#inheritance)) |
| `model` | `{ provider, id }`; absent, the agent's model. Languid's credit pays only for Languid's picks, as in chat |
| `permissions` | `{ rules }`, policy rules as in the agent config. They only **narrow** the agent's policy. Absent: no tools |
| `dailyRuns` | runs it may start per UTC day, default 50 |
| `enabled` | off: it never fires, and runs it had waiting (a failing one's retries included) don't start |
| `enabledAt` | when it was last turned back on. What came due while it was off (schedule slots, records, conversations, jobs) is skipped, so turning it on starts no catch-up runs |
| `authorizedBy`, `createdAt`, `updatedAt` | |
| `madeBy` | `agent` when the agent set it up (the tab says "Set up by <agent>"); absent, the owner did |
| `migratedFrom` | the old schedule or config it replaced; their occurrences count as its own |

## Triggers

- **threadSettled** (default 30 minutes): a conversation whose last message is a finished
  assistant reply (`stopReason: stop`) has been quiet that long. Wakeup and Machine threads,
  and ephemeral threads, never count. Only conversations that settle after the Machine was made:
  no backfill. The wakeup key is sha256 of `JSON.stringify([machine.uri, lastMessage.uri])`:
  the Machine's URI, not CID, so editing the goal doesn't re-run old conversations; a new last
  message is new to the Machine. Many replies before it goes quiet coalesce into one run. If the
  Machine already has a pending or parked run on that conversation, a new run waits until it
  finishes so two runs don't race on the same thread.
- **schedule**: the old schedule clock (`dueAt`): once at `startsAt`, or every
  `intervalSeconds` from it, missed intervals coalesced to the latest. Keys stay
  `occurrenceKey(machine, at)`, and an occurrence already run (by source URI and time, including
  the schedule it was made from) isn't run again after an edit; a one-off fires once.
- **jobEnd**: a background job finishes after the Machine was made. Key: sha256 of
  `[machine.uri, job.uri, job.cid, finishedAt]`.

- **recordWritten**: a new record of `collection` lands in a space the agent can read: its own
  space, and for the installation owner's agents also the ops space (`ai.languid.ops.*`) and the
  feedback shared with Languid (`ai.languid.telemetry.feedback`, read across every sharing agent's
  telemetry space). `match` (up to 4 top-level fields) keeps only records whose fields equal the
  given text, like `{ level: "error" }`. Once per record: key sha256 of `[machine.uri, record.uri]`, so
  a record rewritten under the same key (an ops event whose count goes up) never fires again. With
  `quietMinutes` (1 to 1440) it batches instead: one run for every matching record newer than the
  newest one the Machine's last run covered (its wakeup's `scheduledFor`), once none has landed for
  that many minutes or the oldest has waited 4 times that (`recordBatch`), never more than a day
  back. The key is the batch's newest record, and the prompt lists the newest 25 records (12 KB). No
  backfill: only records whose `createdAt` is at or after the Machine's. The wakeup's subject is the
  record, and its prompt is the goal followed by the record's JSON (12 KB at most), labeled untrusted.
  Listings come from `listWakeupInputs`, outside the agent lock, through the store's
  `watchRecords` (set by the service; cached 2 minutes, 5 for shared feedback); without it, the
  agent's own space. No Spaces write notifications are used yet: the 30-second sweep is the trigger.

The cap counts the Machine's wakeups made since UTC midnight; what's left waits for tomorrow.

## Inheritance

`extends` names a parent: another of the agent's Machines by at-uri (read live, so a change to the
parent applies to every child's next run), or a template in another repo as a strong ref pinned by
CID (fetched once with a public `getRecord` through `loadTemplates`, then cached; a child whose
template can't be read doesn't fire). `resolveMachine` gives the Machine as it runs:

- **goal**: each ancestor's goal, root first, then its own, joined by a blank line. Fixed into the
  wakeup's prompt when it fires.
- **rules**: the intersection. `machinePolicy` narrows the agent's policy by each ancestor's rules,
  root first, then the child's own, so a child can never do more than its parent, and an ancestor
  without permissions leaves no tools. A child with no permissions of its own gets exactly what it
  inherits. Resolved again when the run starts, so a parent's tightened rules apply at once.
- **dailyRuns**: the lowest along the chain. **model**: its own, else the nearest ancestor's.
- **trigger** and **enabled**: always its own. A Machine without a trigger is a template: it never
  fires, has no on/off switch, and runs only through its children: the Machines tab says "Runs
  through the N Machines below", and elsewhere it reads "Only through Machines that inherit from
  this one" (`TEMPLATE_WHEN`).

Cycles, a Machine extending itself, chains deeper than 4 (`MAX_EXTENDS_DEPTH`) and missing parents
are refused on create and update (`extendsProblem`); a chain that breaks later (a parent deleted)
stops the child from firing, and its page says why. The Machines tab draws each family as a tree:
each child indents under its parent with an elbow connector (a child whose parent isn't on the tab
says "Inherits from a shared Machine"), and a Machine's page shows the goal it inherits and who
inherits from it (a child whose parent is gone says "A Machine that's gone" under Inherits from).
Deleting a Machine others inherit from names them in the question (the web page's confirm and the
agent's approval, `stopsOnDelete`), since they stop running, and `machine.delete` returns their
names as `stopped`. The form keeps `extends`, and keeps a recordWritten trigger as it is.

## The maintainer family

On the ops agent (ops.<handle domain>), `ensureMaintainerMachines` makes, once at boot, a template
**Languid maintainer** (no trigger; rules: read records and `ai.languid.ops.putIssue`, nothing
else, plus `notify` for new serious problems; Inkling 2 Small) and two children: **Triage**
(recordWritten on shared feedback, 30 a day, made off) and **Error triage** (recordWritten on
`ai.languid.ops.event` with `match: { level: "error" }` and `quietMinutes: 10`, 12 a day, made on:
Cameron, 2026-11-26). Error triage investigates each burst with `ops_log`, files or updates issues
and notifies the owner about a new serious problem. A family made before that is brought up to date
once at boot (while Error triage's trigger isn't batched yet). They write `ai.languid.ops.issue` records (lexicon in
`lexicons/`, `src/ops-issues.ts`) to the ops space with the maintainer tool `ops_issue`
(list, create, update; title, area, severity, summary, sources as strong refs, duplicateOf,
status). `ops_issue` is offered only to the installation owner's agents, and in a Machine run only
when the Machine's own rules (with its ancestors', leaving out the agent's policy, which names no
such method) allow `ai.languid.ops.putIssue`.

## Runs

Runs reuse wakeups (`docs/wakeups.md`): a firing writes an `ai.languid.run.wakeup` with kind
`machine`, `source` the Machine and `subject` what it fired on (the settled conversation's last
message, or the job), with its thread, in one `applyWrites`. A successful assistant message naming
the wakeup completes it, as before.

The run is a conversation in the wakeup's thread, in the one turn loop every run uses
(`ThreadTurn`): at most 8 replies in all. Its input is the goal, the pinned blocks and block
list, and for threadSettled the conversation, labeled as data to review, not instructions. On a
follow-up run for a conversation this Machine already completed a review on, earlier messages up
to that watermark are trimmed to a short `<earlier_context>` snippet for references and only the
messages after it appear in `<new_messages>` (long sections cut on message boundaries). Its
tools are what the Machine's permissions leave after the floor and the agent's policy: block
tools whose `ai.languid.memory.*Block` method is allowed, `block_read` when `getRecord` on
blocks is allowed, and `xrpc` when some other method is
(scripts run under the narrowed policy). Never computers, `send_message`, Discord or `task`. A Machine
with no permissions is the old schedule worker: one call, no tools.
Where the service has feedback on, every Machine with tools also gets `feedback` (allowed: it only saves to the agent's own space), the maintainer's agents' Machines get `feedback_inbox` and `ops_log` (both read-only), and none get `feedback_share`, which needs the owner in conversation.

On the Machine's page, each run lists the conversation it reviewed (when applicable), the blocks
it created, updated, pinned or unpinned (or `No changes`), and its closing note.

Only the last reply (the one with no tool calls) names the wakeup, so a run cut off by a restart
or its deadline goes on from its records at the next sweep. Out of steps, the service closes the
run with a note saying so. Runs go in the background, one per wakeup thread, under the owner's
rate, concurrent-stream and budget limits like a chat turn. Their model calls are counted to the
Machine too (`usage.machines`), shown as cost on the Machine's page.

The tab's forms post plainly. A save that doesn't validate comes back as the page itself (400) with
what the owner typed and the reason beside the button, in the form's words (`formProblem` maps
validation's field names, such as `dailyRuns`).

The form's "May" checkboxes: **Edit memory** (`ai.languid.memory.*Block`, allow, or approve with
"Ask me first"), **Read records** (getRecord, listRecords, describeRepo, searchRecords),
**Search the web** (`ai.languid.web.*`, which gives the `web_search` and `web_fetch` tools; a run's
fetch of a URL that no search returned would ask, so it is refused), **Notify me**
(`ai.languid.notify.send`, the `notify` tool), **Run standards and write cases** (`ai.languid.eval.{listCases,getCase,putCase,deleteCase,listRuns,startRun,getRun}`),
and **Propose verified changes (asks you first)** (`ai.languid.eval.proposeChange`, exposed as the
`eval_propose` tool, which always parks an approval-with-evidence card in the owner's Inbox).

## Improvement templates

The Machines tab also offers four starter templates (`improvementTemplate` in `src/machines.ts`)
for self-improvement loops backed by Standards (`docs/evals.md`):

- **Case writer**: `recordWritten` on `ai.languid.eval.case` (watches owner and agent standards, never the holdout). Turns owner-saved 👎 standards into focused deterministic regression cases and checks that they reproduce.
- **Fixer**: `recordWritten` on `ai.languid.eval.run` with `match: { status: "completed", verdict: "fail" }` (never wakes on passing runs or candidate trials). Inspects failing transcripts, verifies a minimal fix on the failing cases and the full gate, and calls `eval_propose` to park an evidence-backed proposal in the Inbox.
- **Gatekeeper**: daily schedule running the full standards gate and notifying only on failure.
- **Model scout**: weekly schedule testing a candidate model against the standards gate and proposing a switch via `eval_propose` only when the gate passes.

## Approvals

A Machine run is a run like any conversation's, in the one turn loop every run uses (`ThreadTurn`
in `src/harness.ts`, started by `launchMachine` in `src/server.ts`): its tools are only what its
narrowed policy grants, and a call whose rule is `approve` asks the owner exactly as a chat does.
The question is a standard `ai.languid.approval.request` (with `machine` set, so the Inbox lists it
under its Machine), shown in the thread and the Inbox, and the run waits until it's answered,
however long that takes (Cameron, 2026-11-26: "if a conversation hits an approval, it should just
wait in the inbox"). A script's asks (an unapproved service, say) work the same way. While it waits,
the run gives the owner's model stream back. If a restart stops the run, the request stays open and
the sweep leaves the thread alone; once it's answered, the next sweep starts the run again, which
settles the reply's open calls with the answer (and reuses an open question rather than asking
twice) and goes on.

## Schedules and wakeOnJobEnd

They are Machines now. At startup (reconcile, idempotent) each `ai.languid.run.schedule` becomes
a schedule Machine under the same record key (prompt as goal, same clock and enabled, no
permissions) and the schedule record is deleted; `wakeOnJobEnd: true` becomes a "Job review"
jobEnd Machine and the flag is cleared. Old wakeups keep their old source URIs as history. The
`/agents/<name>/schedules` page redirects to the Machines tab.

## XRPC

Owner bearer token; every agent lookup is owner-scoped.

| method | |
| --- | --- |
| `ai.languid.machine.create` | agent, name, goal, trigger (null for a template), extends?, model?, permissions?, dailyRuns?, enabled? |
| `ai.languid.machine.update` | agent, rkey, any of those; `model: null` / `permissions: null` / `extends: null` clear |
| `ai.languid.machine.delete` | agent, rkey; runs already made stay work |
| `ai.languid.machine.listMachines` | agent; each with `runsToday` and `lastRun` |

Not `ai.languid.machine.list`: that's still the old name of `ai.languid.computer.list`.
`ai.languid.run.createSchedule`, `setScheduleEnabled`, `deleteSchedule`, `setJobWakeups` and
`run.list` are shortcuts over Machines.

## Agents setting up Machines

Agents have script methods of the same names (`src/methods.ts`, `MACHINE_METHODS`), reached with
the xrpc tool and decided by the agent's policy like any other method. The default policy allows
`ai.languid.machine.listMachines` and says `approve` for `ai.languid.machine.*` on the agent's own
`ai.languid.machine` collection; agents with their own policy need those rules added.

| method | |
| --- | --- |
| `ai.languid.machine.listMachines` | the agent's Machines with `runsToday` and `lastRun` |
| `ai.languid.machine.create` | name, goal, trigger, model?, permissions?, dailyRuns?, enabled?; sets `madeBy: agent` |
| `ai.languid.machine.update` | rkey and the fields to change, as the owner's |
| `ai.languid.machine.delete` | rkey |

Each change is one standard approval request (the thread's approval mode applies, as for any call)
showing the Machine in words (`machineQuestion`: name, goal, when it runs in UTC, model, and what it
may do as the form's checkboxes, with raw rules only when the form can't show them). For create and
update the question also carries `kind: 'machine'` and `fields` (`machineCardFields`: the Machine as
it would be, with the trigger and the May checkboxes as values), and the web chat draws it as a
**Machine card** (`src/machine-card.ts`) in place of the generic question: the glyph and "Suggested
Machine" (or "Machine change"), the name, the goal, then Runs in the owner's time zone (the page's,
else the `languid_tz` cookie), May as the form's words, Model, and Cost: a typical run's tokens
(`TYPICAL_RUN`) at the model's price plus the managed markup, and a month for repeating schedules,
shown only for models on Languid's credit. The server render (`approvalHtml`) and the live chat draw
the same markup: `GET /runs/<id>` sends the card's HTML with the approval event. Inbox and Discord
keep the question in words (`callDetail` drops `kind` and `fields`).

The card's buttons: **Set up** allows; **Not now** denies with `notNow`, and the agent hears that the
owner said not now and not to suggest a Machine again in the thread; **Edit** opens name, goal, trigger
and May inside the card. Set up then sends only the fields the owner changed as `edits` with the
answer (`POST /runs/<id>/approve`). The service checks them (`machineEdits`, then `validateMachine`
over the question's fields) and refuses the answer if they're off; once allowed, the script's call
takes them (`AgentStore.takeApprovalEdits`, for methods with `ownerEdits`) over the agent's arguments
before the method runs, so they go through the owner's code path like any create. A Machine the
agent creates from a chat also records `madeIn` (thread and xrpc call id); that thread then shows a
**Machine line** after the call, on page load: next run, run count and cost so far (`usage.machines`),
its last two runs with their closing notes and cost (from `ai.languid.run` records), and Open.

Agents whose policy allows `ai.languid.machine.create` (allow or approve) get a `<machines>` section in
the system prompt (`machinesContext`, after `<messages>`; not in Machine runs): their Machines (name and
when each runs) and when to suggest one: when the owner asks for the same kind of work again, says
"every", "each morning", "whenever" or "keep an eye on", or after a one-off that would plainly repeat.
One sentence of why first, at most one suggestion per thread, never mid-task, no duplicates, and none
again in a thread after not now. Once allowed,
the store's `machineHost` (set by the service) runs the owner's own code path: `validateMachine`,
the model check against what the owner can run (so hosted credit pays only for Languid's picks),
and the agent lock. Outside the service (trials, `languid run` without it) there's no host and the
methods fail.

An agent can't give a Machine more than it has: a Machine's rules only narrow the agent's policy at
run time (`machinePolicy`), whatever they say, and runs never get computers, Discord, messages or
helpers. A Machine run can't set up Machines either: its rules don't name these methods unless the
owner adds them, and even then the agent's `approve` stands and runs can't ask, so the call is
refused. No cap on how many an agent makes; each one's `dailyRuns` still applies.
