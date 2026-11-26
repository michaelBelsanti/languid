# Ops, telemetry and feedback

Rule (Cameron, 2026-11-19): Languid bugs always go to the ops log. He wants telemetry for bug fixing everywhere, with no content.

## Ops account and space

- A dedicated ops account, `ops.languid.ai`, holds a private ops space (`ai.languid.space.ops/self`) that the installation owner reads. Code: `src/ops.ts`.
- Records: `ai.languid.ops.event` (kinds include `computer`, `report`, `auto_approval`, `compaction`, `stall`, `client-retry`, `client`), `ai.languid.ops.funnel`, `ai.languid.ops.visit`, `ai.languid.ops.message`/`messageRead`.
- Admin pages (installation owner only): /admin, /admin/logs, /admin/control, /admin/feedback, /admin/messages, /admin/system (the languid-system block every agent carries), /admin/owners/<handle>.

## Ops agent

- The ops account is also an agent, `ops`, of the installation owner (Cameron asked, 2026-11-24): same DID and credentials as `state.ops`, its agent space under the owner, on Inkling 2 Small. The service adopts it at boot when it isn't there yet (`adoptOpsAgent`, `src/manager.ts`); it is never created any other way.
- It can't be deleted or moved to another handle (settings refuse; `deactivateAgent` throws): that would deactivate or rename the ops account and stop ops logging and messages from Languid. Its display name, model and instructions can change.
- `ops_log` (maintainer tool, read-only) reads `ai.languid.ops.event` by level, kind and age, problem reports (mode `reports`) and a funnel summary (mode `funnel`). The installation owner's other agents get it too, like `feedback_inbox`; so do their Machines with tools.
- Three starter Machines are made on adoption, all switched off: Bug triage (daily), Feedback digest (weekly), Stall watch (hourly). Each may edit memory and notify. Turn them on from the agent's Machines page; nothing runs or costs anything until then.
- The maintainer family (2026-11-24) is made once at boot: the template **Languid maintainer** (read, write `ai.languid.ops.issue` with `ops_issue`, and notify; nothing else) with **Triage** (each new shared feedback, made off) and **Error triage** extending it. Issues live in the ops space. **Not decided**: whether Triage replaces the Bug triage starter.
- **Error triage is on** (Cameron, 2026-11-26, after a ChatGPT 401 failed one owner's calls for 20 minutes unnoticed): one run per burst of ops errors (batched recordWritten, 10 quiet minutes, at most 40 minutes' wait, 12 runs a day, Inkling 2 Small). It investigates with `ops_log`, files or updates issues, and notifies Cameron only about a new serious problem.
- **Notifications reach Cameron** through the ops agent's notify channels: a Discord bot attached to the `ops` agent on /discord (a DM), the Telegram link, email or browser push on /settings/notifications. With none attached, notify reaches nobody.
- **Sign-in failures**: three model calls in a row refused on authentication for one owner and provider log one ops error of kind `model-auth` (subject the owner's DID; `src/auth-streaks.ts`), once per streak, so Error triage hears about it.

## Telemetry

- **Always on**: funnel steps (sign-up, sign-in, onboarding, first agent, first chat, and their failures), last seen, the per-owner timeline, bug and problem reports.
- **Opt-in** (Settings → "Share usage with Languid", default off): daily page visits and browser errors.
- The funnel only records from about 2026-11-19; earlier sign-ins are backfilled or shown as "not recorded".
- No log shipper and no third-party analytics.

## Control room (/admin/control)

Reads only host state, host memory and the ops space, never agent spaces. Panels: Now, Models and cache, Compaction, Runs (last 200 in memory, reset each deploy), Ops events, Health. Gap: lasting run stats need a counts-only daily rollup of run records into the ops space.

## Feedback from agents

- The agent `feedback` tool writes into the agent's telemetry space; sharing that space (the owner approves) makes ops.languid.ai a reader. Cameron reads it at /admin/feedback. The installation owner's agents also get `feedback_inbox` and `ops_log`.
- Owners send their own from **Send feedback** (the megaphone in the chat's top bar, and the sidebar foot): a small box opens by the button and sends without leaving the page (Cameron, 2026-11-24: "very very low friction, not a whole page"); /feedback is the no-script fallback. It is saved the same way, with the page's agent (else their first), kind `other`, marked `source: 'owner'` with the page path. Sending shares that agent's feedback when it isn't shared yet, and the box says so first.
- Coding agents read it with `just read-feedback` and answer with `languid feedback reply` ([AGENTS.md](../../AGENTS.md#shared-feedback)). The sender hears the reply once, on its next turn.

## Problem reports

`POST /xrpc/ai.languid.ops.report` needs no auth (the installer has no token yet), is rate-limited per IP, and logs ops kind `report`. The Windows installer reports a failing step automatically and asks before sending output. `languid report ["text"] [--logs]` sends a note from any computer. Runners, trays and setup also post scrubbed errors (kind `computer`) via `ai.languid.runner.report`.

## Messages from Languid

Cameron sends product notes to owners' Notifications page (`/notifications`, `src/notifications-page.ts`) from /admin/messages (`src/messages.ts`). No `to` means every owner signed up at send time. The list shows them like an email inbox (sender Languid, subject, a plain-text line); opening one renders its body as Markdown and marks it read; Archive hides it (the `dismissed` list), Archived brings it back. Read and archived keys live in the owner's `ai.languid.ops.messageRead` record. They never show on Home or in the Inbox (Cameron, 2026-11-24: notifications shouldn't lead Home).
