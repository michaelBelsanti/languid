# Routines

A routine is **when** plus a **message** (Cameron, 2026-12-01; it replaced Machines). When it
fires, the message arrives in the routine's own thread and the agent does an ordinary run. There
are no templates, no inheritance, no improvement templates, no ops starters and no scores:
evaluation lives in Standards ([evals.md](evals.md)). The UI says "Routines" for the page and
"routine" in a sentence; the tagline is "Your agent wakes up on its own." Owners manage them on
the agent's Routines page (`/agent/routines`); `/agent/machines`, `/agents/<name>/machines` and
`/schedules` redirect there. Phase 1 shipped 2026-12-01. Phase 2 adds a webhook trigger ("When a
link is called"), which isn't built or documented yet.

Code: `src/machines.ts` (validation, permissions, firing helpers, migration, the worker),
`src/wakeups.ts` (materialization), `src/machines-page.ts` (the page), `src/server.ts` (sweep, XRPC).
The user-facing page is [site/routines.md](site/routines.md).

## Record

`ai.languid.machine` (lexicon in `lexicons/`; the collection name stays, with no data migration),
in the agent's space, TID key, no per-agent count limit. Only the service writes it: for the
owner, or for the agent through its own script methods once the owner approves (see
[Agents setting up routines](#agents-setting-up-routines)). The policy floor still refuses generic
record writes to `ai.languid.*`.

| field | |
| --- | --- |
| `name` | 1-200 characters |
| `goal` | 1-8000 UTF-8 bytes: the **message** the agent gets when the routine fires |
| `trigger` | `schedule { startsAt, intervalSeconds? }`, `recordWritten { collection, match?, quietMinutes? }` ("When something changes"), `networkRecord { collection, from?, mentions? }` ("Network") and `webhook` ("Link") are offered. `threadSettled` and `jobEnd` stay engine-internal (memory after conversations, job review) |
| `extends` | deprecated; see [Migration](#migration) |
| `model` | `{ provider, id }`; absent, the agent's model. Languid's credit pays only for Languid's picks, as in chat |
| `permissions` | `{ rules }`, policy rules as in the agent config. They only **narrow** the agent's policy. New routines created without `permissions` get `{ method: "*", effect: "allow" }`: everything the agent's own policy allows, still never computer, Discord or task tools. Routines made before 2026-12-01 keep their rules |
| `dailyRuns` | runs it may start per UTC day, default 50 |
| `enabled` | off: it never fires, and runs it had waiting (a failing one's retries included) don't start |
| `enabledAt` | when it was last turned back on. What came due while it was off (schedule slots, records, conversations, jobs) is skipped, so turning it on starts no catch-up runs |
| `authorizedBy`, `createdAt`, `updatedAt` | |
| `madeBy` | `agent` when the agent set it up (the page says "Set up by <agent>"); absent, the owner did |
| `migratedFrom` | the old schedule or config it replaced; their occurrences count as its own |

The form has **Name**, **When** (a segmented control: Schedule, Change, Link; only the picked one's
controls show), **Message** and **Model** (optional), each label over its field, and a new routine's
on/off switch beside its title. The schedule is one line: Every [n] [unit] at [time] from [date] [zone]
(Once at [time] on [date]); it posts `date` and `time`, and the server still takes one datetime-local
`at`. With no zone saved, or only UTC, the browser's zone is picked and a suggested time is kept as
written. It has no permission checkboxes and no daily-limit field.

## Triggers

- **schedule**: the schedule clock (`dueAt`): once at `startsAt`, or every `intervalSeconds` from
  it, missed intervals coalesced to the latest. Keys are `occurrenceKey(machine, at)`, and an
  occurrence already run (by source URI and time, including the schedule it was made from) isn't
  run again after an edit; a one-off fires once.
- **recordWritten** ("When something changes"): a new record of `collection` lands in a space the
  agent can read: its own space (for example a new eval, or a finished eval run), and for
  the installation owner's agents also the ops space (`ai.languid.ops.*`) and the feedback shared
  with Languid (`ai.languid.telemetry.feedback`, read across every sharing agent's telemetry
  space). `match` (up to 4 top-level fields) keeps only records whose fields equal the given text,
  like `{ level: "error" }`. Once per record: key sha256 of `[machine.uri, record.uri]`, so a record
  rewritten under the same key (an ops event whose count goes up) never fires again. With
  `quietMinutes` (1 to 1440) it batches instead: one run for every matching record newer than the
  newest one the routine's last run covered (its wakeup's `scheduledFor`), once none has landed for
  that many minutes or the oldest has waited 4 times that (`recordBatch`), never more than a day
  back. The key is the batch's newest record, and the prompt lists the newest 25 records (12 KB). No
  backfill: only records whose `createdAt` is at or after the routine's. The wakeup's subject is
  the record, and its prompt is the message followed by the record's JSON (12 KB at most), labeled
  untrusted. Listings come from `listWakeupInputs`, outside the agent lock, through the store's
  `watchRecords` (set by the service; cached 2 minutes, 5 for shared feedback); without it, the
  agent's own space. No Spaces write notifications are used yet: the 30-second sweep is the trigger.
- **networkRecord** ("Network", src/network-listen.ts; Cameron, 2026-12-15, after the Delvtown session: "a
  Jetstream listener for Delvtown record types"): a record of `collection` created anywhere on the network, read
  from Bluesky's public Jetstream. `from` (at most 100 DIDs; handles from the form, CLI or an agent are resolved
  to DIDs in `createMachine`/`updateMachine`) keeps only those accounts' records; `mentions: true` only records
  that name the agent (its DID, or an at-uri in its repo, as any string value in the record: a reply's parent or
  root, a like's or repost's subject, a follow, a mention facet; never prose). `app.bsky.*` collections need
  `from` (the whole Bluesky post stream is too much for the host; Bluesky mentions already wake agents). Never the
  agent's own records, only creates, and only records with a Jetstream time at or after the routine's `enabledAt`
  or `createdAt` (no backfill). One host-wide socket for the union of enabled routines' collections (at most 100;
  accounts in the socket's filter only when every routine names them), mirrored on the agent's state.json entry
  (`network`, by `syncNetwork` on create, update, delete and each sweep) so the listener needn't load every agent.
  A match is written to `network-listen.json` on the volume before it fires, with the cursor (a restart replays 5 s
  before it, or further back to a watch's own start when the socket hadn't had it, so a Delvetown connection made just before a post doesn't miss it); firing is `fireNow` under the agent lock within `dailyRuns`, key `recordKey(machine.uri, record
  uri)`, so a replay runs once. The prompt is the message, then the author (handle and DID) and the record's JSON
  (12 KB), labeled untrusted. The languid-stream app (`stream-firehose` branch, not deployed) would feed the same
  listener later; nothing about the trigger changes. `LANGUID_NETWORK_LISTEN=0` turns the socket off,
  `LANGUID_NETWORK_JETSTREAM` names other instances.
- **threadSettled** (engine-internal): the memory update after conversations. A conversation whose
  last message is a finished assistant reply (`stopReason: stop`) has been quiet 30 minutes.
  Wakeup and routine threads, and ephemeral threads, never count. Only conversations that settle
  after the setting was turned on: no backfill. The wakeup key is sha256 of
  `JSON.stringify([machine.uri, lastMessage.uri])`, so a new last message is new work and many
  replies before it goes quiet coalesce into one run. If the agent already has a pending or parked
  run on that conversation, a new run waits until it finishes so two runs don't race on the same
  thread. Agent Settings has **Update memory after conversations** (on by default); the old
  "Memory" Machine is no longer listed.
- **jobEnd** (engine-internal): a background job finishes after the record was made (job review).
  Key: sha256 of `[machine.uri, job.uri, job.cid, finishedAt]`.

- **webhook** ("When its link is called", src/webhooks.ts): a `POST /hooks/<id>` to the routine's
  secret link. The id is 32 random bytes (base64url). The record never holds it: the host keeps
  `state.webhooks[sha256(id)] = { agent, rkey, id: sealed, createdAt }`, sealed with
  `LANGUID_SECRET_KEY` (src/secrets.ts), so neither the agent's space nor a copy of the state file
  alone gives a working link. The link follows the trigger (`syncHook` in src/server.ts): made when a
  routine gets this trigger, dropped when it changes or is deleted, and replaced on **New link**. A
  request is read up to 32 KB (413 over), then, under the agent lock: 404 unless the routine is there,
  trusted, on and still a webhook; 429 past its daily cap; then the wakeup key is sha256 of
  `[machine.uri, "delivery", id]` from `X-GitHub-Delivery`, `X-Delivery-Id` or `X-Request-Id`, so a
  redelivery never runs twice, or else of the body and time, with the same body within 10 minutes
  answered as a repeat (kept in memory). `fireNow` (src/wakeups.ts) writes the thread and wakeup in
  one transaction; the reply is 202 and a sweep starts the run, with the usual backoff. The prompt is
  the message, then the request's event, content type and delivery id, then the body in
  `<webhook_body>`, labeled untrusted. The sweep never fires these itself.

The cap counts the routine's wakeups made since UTC midnight; what's left waits for tomorrow.

## Migration

`extends` is deprecated. A one-time startup migration flattens every record that has it: it writes
the resolved goal, rules, model and `dailyRuns` into the record, clears `extends`, and keeps the
same rkey. Inherited goals were the parent's first, then the child's; rules the intersection;
`dailyRuns` the lowest; model the child's or else the nearest ancestor's. The ops "Languid
maintainer" template is deleted once its children are flattened. **Triage** (recordWritten on
shared feedback, off) and **Error triage** (recordWritten on `ai.languid.ops.event` with
`match: { level: "error" }` and `quietMinutes: 10`, 12 a day, on; Cameron, 2026-11-26) are flat
now. Error triage investigates each burst with `ops_log`, files or updates issues
(`ai.languid.ops.issue`, `src/ops-issues.ts`, maintainer tool `ops_issue`, offered only to the
installation owner's agents) and notifies the owner about a new serious problem.

Schedules and wakeOnJobEnd became routines earlier: at startup (reconcile, idempotent) each
`ai.languid.run.schedule` becomes a schedule routine under the same record key (prompt as message,
same clock and enabled) and the schedule record is deleted; `wakeOnJobEnd: true` becomes a "Job
review" jobEnd record and the flag is cleared. Old wakeups keep their old source URIs as history.

## Runs

A firing writes an `ai.languid.run.wakeup` with kind `machine`, `source` the routine and `subject`
what it fired on (the settled conversation's last message, a job or a record), with its thread, in
one `applyWrites`. A successful assistant message naming the wakeup completes it. The run is an
ordinary run in the wakeup's thread, in the one turn loop every run uses (`ThreadTurn`): at most 8
replies in all. Its input is the message, the pinned blocks and block list, and for threadSettled
the conversation, labeled as data to review, not instructions. On a follow-up run for a
conversation already reviewed, earlier messages up to that watermark are trimmed to a short
`<earlier_context>` snippet and only the messages after it appear in `<new_messages>`.

Its tools are what the routine's permissions leave after the floor and the agent's policy, which for
a new routine is everything the agent has in a chat. Never computers, `send_message`, Discord or
`task`. Where the service has feedback on, every run with tools also gets `feedback` (it only
saves to the agent's own space); the maintainer's agents get `feedback_inbox` and `ops_log`
(read-only), and none get `feedback_share`, which needs the owner in conversation. MCP tools are
not offered.

On the routine's own page: its switch, details, recent runs (each opens its thread), its settings
and Delete. Only the last reply (the one with no tool calls) names the wakeup, so a run cut off by
a restart or its deadline goes on from its records at the next sweep. A run has no step cap: it
goes on until the model stops calling tools. Only eval trials have one (`MAX_STEPS`); out of steps,
a trial closes with a note saying so. Runs go in the background, one per wakeup thread, under the
owner's rate, concurrent-stream and budget limits like a chat turn. Their model calls are counted
to the routine too (`usage.machines`; Usage has a by-routine breakdown) and shown as cost on its page
and on Activity.

The page's forms post plainly. A save that doesn't validate comes back as the page itself (400)
with what the owner typed and the reason beside the button, in the form's words (`formProblem`
maps validation's field names, such as `dailyRuns`).

## Failures

A failing routine waits 1 minute before its next try; each failure in a row doubles the wait, up to
1 hour. The wait ends when a run finishes, when the owner answers in the Inbox or when the owner
turns the routine back on. Errors show on Activity. The wait and its count are kept in host.sqlite
(src/wakeup-backoff.ts), so a deploy doesn't start them over: until 2026-12-14 they were in memory,
and a routine on an owner's unfunded model key failed again right after every deploy.

A routine whose run fails 3 times in a row on its model's sign-in, or on the owner's own key having no
credit, is turned off (src/routine-pause.ts; the credit case Cameron, 2026-12-14). No credit means the
provider's HTTP status 402 leading the model error (`isModelNoCreditError`, by status only), on a model
the owner pays for with their own key or plan (`ownerFunded`); a 402 on Languid's hosted models, and
Languid's own BudgetExhausted, don't count. The Inbox shows one card per agent, provider and reason:
"Reconnect <provider>" for a sign-in, "<provider> key has no credit" with Resume for credit. Resume
turns the routines back on and ends the agent's wait. Either kind also turns back on when a run on that
provider works or the key changes.

## Approvals

A run is a run like any conversation's, in `ThreadTurn` (`src/harness.ts`, started by
`launchMachine` in `src/server.ts`): a call whose rule is `approve` asks the owner exactly as a chat
does. The question is a standard `ai.languid.approval.request` (with `machine` set, so the Inbox
lists it under its routine), shown in the thread and the Inbox, and the run waits until it's
answered, however long that takes (Cameron, 2026-11-26: "if a conversation hits an approval, it
should just wait in the inbox"). **Always allow** and Allow all work as in chats. A script's asks
(an unapproved service, say) work the same way. While it waits, the run gives the owner's model
stream back. If a restart stops the run, the request stays open and the sweep leaves the thread
alone; once it's answered, the next sweep starts the run again, which settles the reply's open
calls with the answer (and reuses an open question rather than asking twice) and goes on.

Identical waiting asks (same agent, tool, arguments, computer, MCP server and routine) show as one
Inbox card with a count ("7 runs are waiting on this"); Allow or Deny answers every request, and
the routine's row shows how many runs wait on the owner.

## XRPC

Owner bearer token; every agent lookup is owner-scoped.

| method | |
| --- | --- |
| `ai.languid.routines.list` | agent; each routine with `runsToday` and `lastRun` |
| `ai.languid.routines.create` | agent, name, goal (the message), trigger, model?, permissions?, dailyRuns?, enabled? |
| `ai.languid.routines.update` | agent, rkey, any of those; `model: null` / `permissions: null` clear |
| `ai.languid.routines.delete` | agent, rkey; runs already made stay work |

`ai.languid.machine.listMachines`, `.create`, `.update` and `.delete` keep working as aliases.
Policy rules written for `ai.languid.machine.*` also cover the new names. The computer
methods' pre-rename names (`ai.languid.machine.list`, `.invite`, `.attach`, `.remove`,
`.register`) are gone since 2026-12-12.
`ai.languid.run.createSchedule`, `setScheduleEnabled`, `deleteSchedule`, `setJobWakeups` and
`run.list` are shortcuts over routines. `setScheduleEnabled` and `deleteSchedule` act only on
schedule routines. A routine record the service didn't write is no routine: update and delete answer
`MachineNotFound` for it.

## Agents setting up routines

Agents have script methods of the same names (`src/methods.ts`, `MACHINE_METHODS`), reached with
the xrpc tool and decided by the agent's policy like any other method. The default policy allows
`ai.languid.routines.list` and says `approve` for the rest on the agent's own `ai.languid.machine`
collection; agents with their own policy need those rules added (rules for `ai.languid.machine.*`
count).

Each change is one standard approval request (the thread's approval mode applies, as for any call)
showing the routine in words (`machineQuestion`: name, message, when it runs in UTC, model). For
create and update the question also carries `kind: 'machine'` and `fields` (`machineCardFields`),
and the web chat draws it as a **Suggested routine** card (`src/machine-card.ts`) in place of the
generic question: the glyph, the name, what it does, when it runs in the owner's time zone (the
page's, else the `languid_tz` cookie), the model, and cost: a typical run's tokens (`TYPICAL_RUN`)
at the model's price plus the managed markup, and a month for repeating schedules, shown only for
models on Languid's credit. The server render (`approvalHtml`) and the live chat draw the same
markup: `GET /runs/<id>` sends the card's HTML with the approval event. Inbox and Discord keep the
question in words (`callDetail` drops `kind` and `fields`).

The card's buttons: **Set up** allows; **Not now** denies with `notNow`, and the agent hears that
the owner said not now and not to suggest a routine again in the thread; **Edit** opens Name, What
it does (the message) and When inside the card. Set up then sends only the fields the owner
changed as `edits` with the answer (`POST /runs/<id>/approve`). The service checks them
(`machineEdits`, then `validateMachine` over the question's fields) and refuses the answer if
they're off; once allowed, the script's call takes them (`AgentStore.takeApprovalEdits`, for
methods with `ownerEdits`) over the agent's arguments before the method runs. A routine the agent
creates from a chat also records `madeIn` (thread and xrpc call id); that thread then shows a
**line** after the call, on page load: next run, run count and cost so far (`usage.machines`), its
last two runs with their closing notes and cost, and Open.

Agents whose policy allows `ai.languid.routines.create` (allow or approve) get a `<machines>`
section in the system prompt (`machinesContext`, after `<messages>`; not in routine runs): their
routines (name and when each runs) and when to suggest one: when the owner asks for the same kind
of work again, says "every", "each morning", "whenever" or "keep an eye on", or after a one-off
that would plainly repeat. One sentence of why first, at most one suggestion per thread, never
mid-task, no duplicates, and none again in a thread after not now. Once allowed, the store's
`machineHost` (set by the service) runs the owner's own code path: `validateMachine`, the model
check against what the owner can run (so hosted credit pays only for Languid's picks), and the
agent lock. Outside the service (trials, `languid run` without it) there's no host and the methods
fail.

A routine can't give an agent more than they have: its rules only narrow the agent's policy at run
time (`machinePolicy`), and runs never get computers, Discord, messages or helpers. A run can't set
up routines either unless the owner adds those rules, and even then the agent's `approve` stands
and runs can't ask, so the call fails. No cap on how many an agent makes; each one's `dailyRuns`
still applies.

---

## The wakeup layer (first slice)

> Schedules and job reviews are now [routines](#routines) at the top of this page: each old schedule
> became a schedule routine, and `wakeOnJobEnd` a jobEnd one. Wakeups are still how every routine
> run happens; the commands and methods below work as shortcuts over routines. What follows is the
> wakeup layer.

A wakeup is a durable cause for one model step, not a process that must stay alive.
Schedules, events and responses live in the agent's private Space under its DID.
A replaceable service observes time and job outcomes; records are the source of truth.
Nothing is published to a public relay.

### Use

Requires a service running this version; creating a schedule authorizes inference and
its cost. It does **not** grant computer access or tool approval.

```sh
# One review at this instant (replace the timestamp with your intended time):
languid routines add blip --at 2026-11-15T09:00:00Z 'Review your pinned memory.'

# Repeat every 24 hours, anchored to that UTC instant:
languid routines add blip --at 2026-11-15T09:00:00Z --every 86400 'What needs attention?'

languid routines list blip
languid routines disable blip <schedule-rkey>
languid routines enable blip <schedule-rkey>
languid routines delete blip <schedule-rkey>

# Off by default. Enabling also discovers previously completed recorded jobs:
languid routines jobs blip on
languid routines jobs blip off
```

The service reconciles at startup and every 30 seconds, processing at most one item
per agent per sweep. It uses the agent's configured model and existing owner billing,
budget, rate and concurrent-stream limits. Each item allows one model response,
1024 maximum output tokens, no tools, and a 60-second inference deadline. Failures
remain pending with the same exponential retry backoff (kept across restarts), capped at an hour.

This worker can review pinned blocks and the event payload. It cannot read
unpinned blocks, update blocks, run a command, or launch a tool loop. Those are
future workers, not silently granted capabilities of a schedule.

### Records and work identity

- `ai.languid.run.schedule`: no longer written; each one becomes an `ai.languid.machine`
  at startup and is deleted (see Migration above).
- `ai.languid.run.wakeup`: source URI and CID, kind (`schedule`, `job`, or `machine` with a
  `subject`), intended
  time, a snapshot of the prompt/event, dedicated thread, optional originating
  job thread, createdAt. Events are immutable.
- `ai.languid.conversation.message`: a successful assistant response carries a
  `wakeup: { uri, cid }` link. **That response is the completion**, in the same
  record. There is no separately updated done flag.

A wakeup's rkey is lowercase hex SHA-256 of UTF-8
`JSON.stringify([source.uri, source.cid, scheduledFor])`. Schedule occurrence times
are normalized UTC ISO strings with milliseconds. The source revision participates
in identity. Observing the same occurrence twice cannot produce two events.

Private Space record URIs include the space reference and member DID. References
use the exact URI returned by SpaceRepo, not a fabricated public-repo AT URI.
The source CID preserves version provenance; it does not promise that an old
mutable schedule revision remains retrievable. The prompt snapshot in the event
is the execution input.

A wakeup and its dedicated conversation thread are created atomically through
`com.atproto.space.applyWrites`. Its model input is rendered from the event as an
**automated wakeup, not an owner message**. No user-message record is fabricated.
The assistant response appears in that thread and names the event it answered.
Automated threads do not replace the default interactive `run -c` thread.

Pending work is derived by comparing event references against successful assistant
responses. Error/aborted outputs do not complete work. Inference can be repeated
after a crash, possibly incurring another provider charge. Once a response is in
records, restart reconciliation discovers it even if its write acknowledgement was
lost. No queue database or in-memory run status is needed for recovery.

### Clock and job semantics

One-off schedules fire once. Intervals use UTC elapsed seconds, minimum 60 seconds;
there is no cron parser or daylight-saving-time interpretation. After downtime,
only the latest due interval is materialized, rather than replaying every missed
interval. Already materialized occurrences remain work: disabling or deleting a schedule
stops future materialization, not events already written. Deleting removes the schedule
record from the PDS.

A job review is opt-in through the agent config's `wakeOnJobEnd`. A finished job
record is the source, including its terminal revision CID. Reconciliation discovers
completions even if the service missed their notification. A review has its own
thread and links to the original; it does not inject a turn into an attached pi
session. Job output is bounded and explicitly labeled untrusted data.

### XRPC surface

All methods require the owner's bearer token; every agent lookup is owner-scoped.
The generic agent script tool cannot create schedules or enable job wakeups.

| method | kind | input/output |
| --- | --- | --- |
| `ai.languid.run.createSchedule` | procedure | agent, prompt, startsAt, optional intervalSeconds/enabled; returns schedule record |
| `ai.languid.run.setScheduleEnabled` | procedure | agent, rkey, enabled; a schedule routine only (another is `InvalidRequest`) |
| `ai.languid.run.deleteSchedule` | procedure | agent, rkey; deletes the schedule record, a schedule routine only (another is `InvalidRequest`) |
| `ai.languid.run.setJobWakeups` | procedure | agent, enabled |
| `ai.languid.run.list` | query | agent; returns schedules, wakeups, pending event references and wakeOnJobEnd |

Record lexicon drafts are in `lexicons/`. These are not yet published or DNS-resolvable;
XRPC lexicons and the existing message/config lexicons still need publication work.
`spaceAgentLexicon()` includes the new collections. When rolling out a deployment,
republish the Space declaration through the normal admin path; do not assume an
already published declaration advertises newly added collections.

### Coordination and next steps

This is deliberately a **single-authoritative-dispatcher** implementation. Its
per-agent service lock is the local claim, and existing active-run guards prevent
a headless interactive run from borrowing its harness. A crash loses the claim;
retry is safe because this worker has no tools. ATProto is not being used as a
compare-and-swap or distributed locking system.

External worker claim/complete XRPC, lease fencing, durable claims for side-effecting
tools, multi-step model/tool work graphs, latency classes, cancellation and per-event
budgets remain future work. Do not run two service instances against the same agent.
A replacement host can reconstruct pending inputs and outputs, but authority must
be handed off explicitly. Moving PDS hosts while preserving record URIs and bytes
preserves these links. Moving to a different space authority rewrites URIs and CIDs:
the existing generic authority migration has not been extended to rebase this
reference graph. Do not use it on wakeup histories until that migration is supported.

The scanner currently lists records; that is intentionally simple, not a scalable
index. A pending-work index can replace it as a rebuildable cache without changing
the record semantics. A private authenticated change stream can reduce polling
later; missing a notification must never lose work.

For tests, `createService({ wakeups: false, ... })` disables the timer and its
`tickWakeups()` method performs one explicit sweep. Unit tests cover identity,
coalescing, opt-in, failure and ambiguous-write recovery. The service integration
test exercises the real dev Spaces PDS with a faux model and a service restart.
