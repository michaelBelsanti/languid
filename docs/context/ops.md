# Ops, telemetry and feedback

Rule (Cameron, 2026-11-19): Languid bugs always go to the ops log. He wants telemetry for bug fixing everywhere, with no content.

## Ops account and space

- A dedicated ops account, `ops.languid.ai`, holds a private ops space (`ai.languid.space.ops/self`) that the installation owner reads. Code: `src/ops.ts`.
- Records: `ai.languid.ops.event` (kinds include `computer`, `report`, `auto_approval`, `compaction`, `stall`, `client-retry`, `run-failures`, `client`), `ai.languid.ops.funnel`, `ai.languid.ops.visit`, `ai.languid.ops.message`/`messageRead`.
- Guardrails (2026-12-05): `run-failures` (error) when 50% or more of the runs that ended in 15 minutes failed, at least 5, any source, once an hour (`Health.run`, `src/health.ts`); a boot `self-check failed` event when the service's own smoke check (`src/smoke.ts`) fails a minute after start. Both ops only, never an owner's Inbox. `just deploy-host` runs the same smoke check against languid.ai and exits non-zero when it fails.
- Admin pages (installation owner only): /admin, /admin/signups (who signed up in a window and what they did next: invite, steps, messages and routines counted, trouble; counts only), /admin/logs, /admin/analytics and /admin/analytics/funnel, /admin/control, /admin/feedback, /admin/messages, /admin/system (the languid-system block every agent carries), /admin/owners/<handle>.

## Ops agent

- The ops account is also an agent, `ops`, of the installation owner (Cameron asked, 2026-11-24): same DID and credentials as `state.ops`, its agent space under the owner, on Inkling 2 Small. The service adopts it at boot when it isn't there yet (`adoptOpsAgent`, `src/manager.ts`); it is never created any other way.
- It can't be deleted or moved to another handle (settings refuse; `deactivateAgent` throws): that would deactivate or rename the ops account and stop ops logging and messages from Languid. Its display name, model and instructions can change.
- `ops_log` (maintainer tool, read-only) reads `ai.languid.ops.event` by level, kind and age, problem reports (mode `reports`) and a funnel summary (mode `funnel`). The installation owner's other agents get it too, like `feedback_inbox`; so do their routine runs.
- The ops agent has two routines, made flat with no template (Cameron, 2026-12-01): Triage (shared feedback, off) and Error triage (new errors, on). See [../routines.md](../routines.md#migration). There are no starter routines for other agents.
- The maintainer family (2026-11-24) is made once at boot: the template **Languid maintainer** (read, write `ai.languid.ops.issue` with `ops_issue`, and notify; nothing else) with **Triage** (each new shared feedback, made off) and **Error triage** extending it. Issues live in the ops space. **Not decided**: whether Triage replaces the Bug triage starter.
- **Error triage is on** (Cameron, 2026-11-26, after a ChatGPT 401 failed one owner's calls for 20 minutes unnoticed): one run per burst of ops errors (batched recordWritten, 10 quiet minutes, at most 40 minutes' wait, 12 runs a day, Inkling 2 Small). It investigates with `ops_log`, files or updates issues, and notifies Cameron only about a new serious problem.
- **Notifications reach Cameron** through the ops agent's notify channels: a Discord bot attached to the `ops` agent on /discord (a DM), the Telegram link, email or browser push on /settings/notifications. With none attached, notify reaches nobody.
- **Tool loops**: a run stopped because one tool call failed 3 times in a row the same way (same tool, same arguments, same error; Cameron, 2026-12-10) sends the installation owner one note an hour (`toolLoopNote`, `src/tool-failures.ts`): agent, its owner, tool, model, failure kind and cause, the error and the arguments, a link to the thread and to `/admin/logs?kind=tool&subject=<agent>`. For another owner's agent the error has URLs, hosts, emails and paths removed, arguments show only names and sizes, and the thread isn't linked (Cameron, 2026-12-09). A routine call waiting on the owner's yes logs cause `owner-asked`, not `denied`.
- **Sign-in failures**: three model calls in a row refused on authentication for one owner and provider log one ops error of kind `model-auth` (subject the owner's DID; `src/auth-streaks.ts`), once per streak, so Error triage hears about it.
- **Docs searches that find nothing** (Cameron's Mintlify study, 2026-12-11): the docs search (⌘K) posts a query that still matches nothing after 1.5 s to `/api/docs-search-miss`, once per query per page load. It's logged as an info event of kind `docs-search` with only the lowercased query (no IP or account); queries with `@` or 6+ digits, or over 80 characters, are dropped. Read them at `/admin/logs?kind=docs-search` to see which docs are missing.

## Error stream (agent-readable)

Every error Languid sees, as one stream grouped by signature, for agents rather than a dashboard (Cameron, 2026-12-11: "I don't really care about admin, I just want to make sure it is agent-readable"). Code: `src/error-stream.ts`.

- **Read it**: coding agents run `languid errors list --json` (filters `--since 7d`, `--source`, `--code`, `--status`, `--limit`), `languid errors show <signature> --json` for one group's latest occurrences, and `languid errors resolve|ack|reopen <signature> [--note]`. The ops agent and the installation owner's agents use `ops_log` with mode `errors` (same filters, or `signature`). XRPC: `ai.languid.ops.listErrors`, `ai.languid.ops.getError`, `ai.languid.ops.updateError`, installation owner only.
- **Derived, not stored**: groups are worked out on each read from the ops log's error and warn events (90 days), plus error reports agents shared with the maintainer that the ops log doesn't already have (run errors from before the stream). Only a group's status is kept: `ai.languid.ops.errorStatus` in the ops space, rkey = signature. A resolved group seen again shows as `regressed`.
- **Signature**: sha256 of source, code and the first line of the message with ids, numbers, DIDs, at:// URIs, URL paths and queries, emails, @handles and quoted text taken out; 12 hex characters. Sources: service, xrpc, run, job, cli, browser, computer, integration. Codes: a network code (UND_ERR_SOCKET, ECONNRESET), an error name (ScopeMissingError), `HTTP 404`, `unknown-command`, else the ops kind.
- **What feeds it** (ops kinds added 2026-12-11: run, model, wakeup, cli, xrpc, job): every failed run, model call and wakeup (`reportError`, warn); XRPC refusals, 5xx as errors and 400/403/409/413/422 as warnings (`noteRefusal`; not 401, 404 or 429); failed examiner passes, training jobs and imports (`jobFailed`, warn); every failed CLI command and unknown command word, with the client's version (`ai.languid.ops.clientError` from `src/cli-report.ts`; class, message and command word only; off with `LANGUID_TELEMETRY=off`); and what was already there (bugs, crashes, boot self-check, browser errors when shared, computers, inbound, MCP, model sign-in streaks). Another owner's agent's messages lose URLs, hosts, emails and paths (`scrubText`). New sources are warnings so Error triage (which fires on level error) isn't woken by provider blips.
- **Gaps**: errors in a client older than 1.19.0 never reach it (they don't send `clientError`); web page routes' failures outside XRPC are only in stdout.

## Telemetry

- **Always on**: funnel steps (sign-up, sign-in, onboarding, first agent, first chat, and their failures), last seen, the per-owner timeline, bug and problem reports.
- **Opt-in** (Settings → "Share usage with Languid", default off): daily page visits and browser errors.
- The funnel only records from about 2026-11-19; earlier sign-ins are backfilled or shown as "not recorded".
- No log shipper and no third-party analytics.

## Product analytics (src/analytics/)

Decided by Cameron, 2026-11-26 (design: "Analytics on Spaces: design pass" doc): a package inside Languid for now (`src/analytics/`, nothing Languid-specific in it, so it can be extracted), namespace `ai.languid.analytics.*`, hybrid storage, pseudonyms for usage events, rollups kept in the space, essential events always on and usage opt-in. Direction: Languid as one product for building agents that also understand product analytics.

- **Registry.** Event types are code (`src/analytics-events.ts`), seeded at boot as `ai.languid.analytics.eventType` records (key = event name). `track(type, did, props)` refuses unknown types, unknown props and values that don't fit. Prop types are closed (enum, int, bool, route, duration, version): no free text. Flags: `fold` (repeat within 5 min = one event with a count, held until the window ends) and `once` (per subject).
- **Subjects.** essential: the DID; usage: HMAC-SHA256 pseudonym keyed from `LANGUID_SECRET_KEY` (installation token without it), so rotating the secret unlinks old pseudonyms; none: dropped. Usage events need consent (`state.preferences[did].telemetry`).
- **Storage.** Events, rollups and registry live in the existing ops space: same account, same reader (the installation owner), already opened by `OpsSpace`; a sibling space would add an account or membership for no gain. `eventBatch` (TID, one per UTC day per write, every 30 s or 200 events, and on shutdown), `rollup` (`<day>_<type>`), `firstSeen` (per once type: who first, when; the funnel reads it), `state` (op log cursor, last prune).
- **Hybrid consent.** Turning Share usage on or off also writes `ai.languid.analytics.consent` into the owner's own space (`writeOwnerConsent`). Web sign-ins' OAuth scope only covers the profile collection there, so for them the write fails and is logged; state stays what the service reads. **Not decided**: adding the consent collection to `OAUTH_SCOPE` (needs a live consent test on the PDS first).
- **Rollups.** Hourly from the flush loop: new batches via `listRepoOps` since the saved rev (rebuild from `listRecords` when there's no rev or the log doesn't reach back). Open days (2 days) keep 16-hex subject hashes for exact uniques; closed days hold counts only. Daily: events past their type's retention are removed from batches (rewritten batches are marked `pruned` and not recounted), old `firstSeen` entries go. `/admin/analytics` has "Count new events now" and "Recount every kept day" (rebuild).
- **Dogfood (2026-11-27).** Funnel steps double-write as essential once events (`Funnel` `onRecord`), page visits as `page.viewed` (usage, route, pseudonym, fold). The old `ai.languid.ops.funnel`/`visit` collections and /admin pages keep working; switch /admin over after a week of matching numbers, then stop the old writes. Not carried: `sign-up-failed` (no DID), onboarding/about screens (free-text details), failure reasons.
- **Sidebar clicks** (2026-12-03, Cameron asked for click and navigation analytics): `nav.clicked` (usage, pseudonym, fold, 90 days) with `item` (the control's `data-nav` name, enum `NAV_ITEMS` in `src/analytics-events.ts`) and `from` (the page's route template). nav.js posts `/nav-click` only when the server marked the sidebar `data-usage` (Share usage on); the server checks consent and Origin again. App pages' CSP (`script: 'only'`) now allows `connect-src 'self'`, which also lets the feedback box and errors.js work on every app page.
- **Public.** `/what-we-collect` renders the registry; linked from About you → Sharing and docs/site/how-it-works.md.
- **Later**: retention cohorts, per-subject timeline, an agent query tool, user-held mode, deleting one person's events on request.

## Runtime meter (src/meter.ts)

What each agent costs Languid to run, beyond model spend (which `usage.ts` has): per owner, agent and UTC day in `state.json` (`state.meter`), counts only, 90 days kept.

- **Steps**: every model call the service marks with `STEP_OPTION` (chat turns, tasks and Machine runs in harness.ts, schedule wakeups, a client's `model.stream`), counted in `meteredModels`, failed ones too. Not set inside `advance()`, since remote step workers call it on unmetered models. Tokens are split into hosted (Languid's keys) and own key; titles and compaction count tokens only.
- **Runs** by kind (chat and tasks, wakeups, Machine runs), their wall time, and tool calls by placement (service, the owner's runner, the cloud sandbox), counted when the run record is written.
- **Sandbox seconds** per owner (not per agent) when a sandbox stops, paid for or not; **transcription seconds** per agent.
- **Storage**: once a day per agent, after a run, the bytes of its records as JSON and of the blobs they refer to, and whether its space is on Languid's PDS or the owner's own (`pds` on the agent entry). Stubbed threads hold no bodies in memory, so a sample taken while any are stubbed is marked `partial` (a lower bound).
- **Cost estimate**: on the service host, `languid admin costs --from 2026-11-01 --to 2026-12-01 --service-usd <Fly service + Modal step workers> --pds-usd <Fly PDS> --modal-usd <Modal sandboxes> [--json]`. The service bill is shared by steps, the PDS bill by bytes on Languid's PDS (owners on their own PDS take none), the sandbox bill by sandbox seconds and then among an owner's agents by their sandbox tool calls. Model, search and voice spend stay at provider cost in /usage.
- **Fair use**: runtime is free within a daily step limit per agent (Cameron, 2026-11-26). `LANGUID_FAIR_USE_STEPS` sets it; unset means no limit. The check is in `meteredModels`, before a step's model call (chat shows the message; `model.stream` answers 429 `FairUseLimit`); the installation owner is exempt. The number is **not decided**.

## Control room (/admin/control)

Reads only host state, host memory and the ops space, never agent spaces. Panels: Now, Models and cache, Compaction, Runs (last 200 in memory, reset each deploy), Ops events, Health (per minute: loop, locks, slow calls, CPU, steal, heap and RSS). Gap: lasting run stats need a counts-only daily rollup of run records into the ops space.

## Feedback from agents

- The agent `feedback` tool writes into the agent's telemetry space; sharing that space (the owner approves) makes ops.languid.ai a reader. Cameron reads it at /admin/feedback. The installation owner's agents also get `feedback_inbox` and `ops_log`.
- Owners send their own from **Send feedback** (the megaphone in the chat's top bar, and the account menu at the sidebar's foot): a small box opens by the button and sends without leaving the page (Cameron, 2026-11-24: "very very low friction, not a whole page"); /feedback is the no-script fallback. It is saved the same way, with the page's agent (else their first), kind `other`, marked `source: 'owner'` with the page path. Sending shares that agent's feedback when it isn't shared yet, and the box says so first.
- Coding agents read it with `just read-feedback` and answer with `languid feedback reply` ([AGENTS.md](../../AGENTS.md#shared-feedback)). The sender hears the reply once, on its next turn.

## Problem reports

`POST /xrpc/ai.languid.ops.report` needs no auth (the installer has no token yet), is rate-limited per IP, and logs ops kind `report`. The Windows installer reports a failing step automatically and asks before sending output. `languid report ["text"] [--logs]` sends a note from any computer. Runners, trays and setup also post scrubbed errors (kind `computer`) via `ai.languid.runner.report`.

## Messages from Languid

Cameron sends product notes to owners' Notifications page (`/notifications`, `src/notifications-page.ts`) from /admin/messages (`src/messages.ts`). No `to` means every owner signed up at send time. The list shows them like an email inbox (sender Languid, subject, a plain-text line); opening one renders its body as Markdown and marks it read; Archive hides it (the `dismissed` list), Archived brings it back. Read and archived keys live in the owner's `ai.languid.ops.messageRead` record. They never show on Home or in the Inbox (Cameron, 2026-11-24: notifications shouldn't lead Home).
