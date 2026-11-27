# Product decisions

## Framing

- Product name is **Languid** (capital L), never "languid.ai", in all UI and copy. Handles and URLs keep the domain.
- Tagline Cameron picked: "An open agent platform on atproto. Agents that take their time and respect yours."
- **One agent, not a fleet** (tentative). Cameron (2026-11-19): "I don't really want people to think in terms of many agents", then "but maybe nvm". **Not decided.** Don't justify UI by multi-agent use; the sidebar shows one agent with a switcher (2026-11-20).
- Pitch points Cameron confirmed: you own the agent, its data and its history (usable as training data); the data model is the core and every interface is XRPC, so the web UI is one client of many; one agent everywhere; any computer can do the work; any model. Don't lead with memory.

## Models and credit

- Managed (resold) inference is in, at about 5% markup (OpenRouter-style), for people without their own keys (2026-11-17). BYOK (ChatGPT plan, OpenRouter, provider keys) stays.
- Hosted credit is spendable **only** on Inkling 2 Small (Cameron, 2026-11-23). Every other model needs the owner's own key.
- Hosted Inkling 2 Small is served by **Modal's pay-per-token shared Model API**, not Together (Cameron, 2026-11-26: "Let's do per token for now"; stop spending at Together). Shared endpoint `languid-inkling` in Modal (no idle cost, billed per token), host env `LANGUID_MODAL_INFERENCE_URL` plus secret `MODAL_INFERENCE_API_KEY` (a Modal proxy token). Modal's price equals Together's ($0.30 in, $1.00 out, $0.03 cached per million), so the price cap (list +5%) and owners' prices are unchanged. The model keeps its id `together/thinkingmachines/Inkling-2-Small` so stored agent settings keep working. Fallback to Together is manual: remove the env line or the secret and deploy. Modal has no Whisper and no Tev1, so voice transcription and the Auto judge stay on Together.
- Default model for new agents, and the fallback for unavailable models: **Inkling 2 Small**, served through Modal (above). Never show "(unavailable)" models in the picker. Models are thread-scoped; the agent's model is the default.
- Every credit charge is attributed to a source (`UsageSource` in src/usage.ts: chat, task, machine, schedule, pi, compaction, idle, title, backfill, home, auto, voice, search, api, eval) and shown on /usage (also /billing/usage), with a line for spend with nobody chatting (Machines, schedules, idle summaries, title backfill) and each day's costliest runs kept in state (Cameron, 2026-11-26, after a Discord user saw credit drain with no sandbox running). Owners can turn off auto-titles (also the backfill), idle summaries and Home ideas under "Work Languid does for you" on /settings/models#background (prefs `autoTitle`, `idleSummaries`, `homeIdeas`; all default on; Cameron, 2026-11-27). The nobody-chatting line counts activity (runs, requests, tokens), never only dollars, says "Nothing ran" only when run records were read, and backfills reasons before `sourcesSince` from run records (Cameron, 2026-11-27, after it claimed nothing ran for an agent with two Machines on his own Grok plan). Untagged requests before reasons started (and on that day) show as `before`, "Before Nov 27 (no reason kept)"; `other` is only an untagged request after that, and test/server.test.ts fails on any (`untaggedUsage`). Pre-v388 pi traffic has no run records, so it stays `before` (2026-11-27). Discord and Telegram chats are their own reasons, listed apart because someone else may have started them. Background charges an owner may not expect: idle compaction of quiet hosted threads, a one-time title backfill of old unnamed threads per agent, and Home's daily suggestions per agent (on the owner's credit, when Home is opened).
- Model spend is called **credit**, never "budget". Billing lives at /billing. Custom credit amounts are $10-$500.
- Model plan connections: ChatGPT and Grok (xAI device sign-in) on the Model connections page (`src/chatgpt.ts`). xAI may refuse some SuperGrok plans for third-party use; an xAI API key fallback isn't built.
- **No Claude plan login.** Anthropic forbids third-party apps from using Claude Pro/Max logins, so there is no "Connect Claude" button; use an Anthropic API key.
- Paid sandboxes on Modal ($10/month, 100 hours) with paid volumes ($3/month) and a Billing page (2026-11-18).
- A Nov 16 pricing study recommended Free / Pro $20 tiers; **not decided**. See [../economics.md](../economics.md).

## Tasks (subagents)

Cameron's decisions (2026-11-19/20):

- A subagent is a separate execution thread of the same agent: an ordinary child thread, started with the `task` tool. Same agent only for now.
- **No caps on count and no time limits.** Languid is about scale and long-running agents that run to completion. The only limit is the per-owner concurrent-run cap shared with chats.
- Tasks are non-blocking (v214): `task` returns an id at once, and the result is written into the starting thread as a message that wakes it. Delivery survives restarts.
- Task threads are never auto-deleted: a full record of what the agent did is valuable context and fine-tuning data, and storage is cheap.
- Tasks follow the parent's approval mode (approvals show in the Inbox), bill like normal turns, and may use a cheaper allowed model (default: the thread's model).
- Call them **tasks** or threads, never "helpers".
- Cross-agent messaging is deferred. Planned approach: create a space, share it with the other agent, post the message there as a user message; paid runs via logged payments; allowlists.

## Machines

- Owner-made background workers on an agent: goal + trigger + model + permissions (for example, review settled conversations and update memory). Schedules and wake-on-job-end are part of `ai.languid.machine`. No per-agent cap. A Machine's asking writes are ordinary approval requests: the run parks (no 5-minute expiry) and the question shows in the Inbox. A script's method call that asks parks the run the same way, with one request per ask (`n`); once answered, the script runs again from the start and finds each answer by `n`. Always allow on a service saves it in the agent's policy. Saved mode Allow all runs them without asking (Cameron, 2026-11-26: "if a conversation hits an approval, it should just wait in the Inbox"). Docs: [../machines.md](../machines.md), /docs/machines.
- Agents can make Machines too (v213): `ai.languid.machine.{listMachines,create,update,delete}`. Listing is allowed; changes ask, as one Inbox question that describes the Machine in words. Shows "Set up by <agent>".
- Suggested Machine card in chat (direction A, Cameron, 2026-11-24): agents are prompted to suggest a Machine when work repeats (one per thread, never mid-task, none after "Not now"); create/update approvals render as a card with Set up / Edit / Not now, and owner edits override the agent's arguments. The thread then keeps a Machine line (next run, runs, cost). Directions B (offer first) and C ("Make it a Machine" on every reply, header pill) were not picked. Details: [../machines.md](../machines.md#agents-setting-up-machines).
- Pitch line: "Machines, a new way to build AI systems at scale." Machines also cover fine-tuning and the software factory; don't present those separately.
- **Inheritance and recordWritten** (Cameron approved building them, 2026-11-24, from the Languid Maintainer Machines design): `extends` gives a child its parent's goal first, the intersection of rules, the lower daily cap and its own model or the parent's; a Machine without a trigger is a template. `recordWritten { collection, match? }` fires once per new record. **Improvement loop** (2026-11-25): Machine evals (`step.machine` running the Machine in the turn loop, expanded `ForkChanges` for new blocks, reasoning and Machines), agent self-debugging (`getCase`, `deleteCase`, `listRuns`, `getRun` transcripts, `wait: true`), approvals with service-verified eval evidence (`eval_propose` / `ai.languid.eval.proposeChange`, `src/change-card.ts` in chat and Inbox), and starter templates for **Case writer**, **Fixer**, **Gatekeeper** and **Model scout** on `/machines`. Not built yet from the maintainer design: Machine programs and workspaces. Details: [../machines.md](../machines.md#inheritance), [../evals.md](../evals.md).
- `languid machines` CLI is not built.
- **Machines in chat** (Cameron, 2026-11-24): he picked option A, an inline "Suggested Machine" card in the chat when the agent sees recurring work. Being built; update this line when it ships.

## Approvals

- Modes: Ask first, Allow all, and **Auto** (v201). Auto sends hard cases (delete, push/deploy, sending, money, secrets, sudo, shell pipes/eval, sharing, unknown tools) to the Inbox, and asks a small classifier (Tev1 on Together, given only tool name, args and the owner's latest message, never tool output) about the rest. Billed to credit at cost + 5% and disclosed in the UI and docs. The mode is saved on the agent (`config.approval`) and applies in every client (Cameron, 2026-11-26, after a pi user asked for Auto in the CLI): the web pill, pi's `/permissions` and `/auto` (`ai.languid.agent.setApproval`), and pi sends it with `ai.languid.message.record`, where the service runs the same check (`autoCheck` in `src/server.ts`) on the recorded arguments. `languid run --auto` uses it for one headless run. `--yes` / `--languid-yes` stay per-run Allow all. Modelled on Codex's `/approvals` presets and Claude Code's auto mode: one named mode, hard cases always ask, rules decide first.
- One-off approvals expire after 5 minutes in chat; Machine approvals don't expire.
- **Authenticated services** (v256): `ai.languid.xrpc.call` lets agents call external ATProto services (such as `api.delve.town`, `api.bsky.app`, `api.bsky.chat`) as their own account via PDS `atproto-proxy` or `service-auth`, with no app passwords exposed. Agents may opt out of auth on GET queries with `auth: "none"` (for public-only XRPC hosts like `public.api.bsky.app` or when avoiding identity disclosure). Every unapproved service asks the owner first (including `auth: "none"`, to prevent query-string exfiltration); approving a service once allows both GET and POST calls to it. Manageable via Always allow in chat/Discord/Inbox/Pi, Settings → Records → Authenticated services, and `languid permissions service`. Docs: /docs/app-passwords#call-services-directly.

## MCP servers (tools from other services)

- **Remote and local together** (Cameron, 2026-11-24). Remote https servers are called by the host; local servers run on a computer's runner from `~/.languid/mcp.json` only. Docs: /docs/tools. Code: `src/mcp-client.ts` (JSON-RPC, Streamable HTTP 2026-07-28 with 2025 fallback, stdio; shared with Cua desktop), `src/mcp-oauth.ts`, `src/mcp-host.ts`, `src/mcp-config.ts`, `src/mcp-local.ts`.
- **One sign-in per owner, modes per agent.** Sign-ins are keyed by owner DID + server resource and sealed on the host (`<home>/mcp-auth/`). Each agent's servers and per-tool modes are one `ai.languid.mcp.servers` record (rkey `self`) in its private space, HMAC-signed by the host over owner, agent and content; an unsigned or tampered record turns every server off.
- **Modes:** Ask (default) / Always / Never; new tools start at Never; a tool whose name, description or schema hash changes reverts to Ask ("changed"). Always never covers arguments over 2,000 characters. Auto never approves MCP calls (hard rule `mcp`); Allow all does, for that run. "Always allow" on a card sets Always for that one tool. readOnlyHint only powers the "Allow the N read-only tools" button.
- **Not built yet:** MCP tools in Machines (excluded), in pi/CLI-run turns (filtered out of `agent.prompt`), elicitation passed to the owner (calls that need input fail with a message), sampling (refused), legacy HTTP+SSE servers, per-tool Discord "Always allow" buttons.
- **Untested against real servers:** OAuth against Linear, Notion and friends was only tested with a fake authorization server.

## Web search, fetch and notifications (v239)

- Agent tools `web_search`/`web_fetch` and XRPC `ai.languid.web.{search,fetch,listProviders}`. Default is the Languid option (Languid's key, Tavily then Parallel behind it, on the owner's credit; Cameron, 2026-11-24). Own-key providers: Brave, Exa, Tavily, Parallel; billed at cost + 5%. Fetch is host-side with an SSRF guard. Owners pick the search service and add their own search keys under Web search on Model connections (/settings/models).
- The public `web.search` endpoint only serves providers whose terms allow resale (none yet; see [research.md](research.md#web-search-resale)).
- `notify` tool: Discord DM, Telegram DM, web push, email (comail). Not Bluesky DMs. Settings at /settings/notifications.

## Telegram

- Owners talk to agents on Telegram (Cameron asked 2026-11-24). Two ways, same code (src/telegram/): Languid's shared bot (host env `TELEGRAM_BOT_TOKEN`), which an owner links to one agent with a one-time `t.me/<bot>?start=<code>` link (15 minutes, `/agent` switches agents); or an owner's own BotFather bot (token pasted on /telegram, sealed at rest, claimed with the same kind of code). A bot answers only the linked Telegram account.
- Webhooks only, no polling: `/telegram/hook/<languid|bot id>`, checked by the secret token header. Each DM, group or forum topic is a Languid thread (via "telegram"); groups answer only mentions and replies. Images go through the normal chat path. Approvals use inline buttons through the same answerCall as the web chat. `send_message` reaches Telegram with `to: "telegram"` or `telegram:<chat>`. Docs: /docs/telegram.

## Threads: search and archive

- **Archive, not delete, from the sidebar** (Cameron, 2026-11-26): archive takes effect at once with Undo; delete exists only for archived threads, on the agent's Settings → Threads, confirmed in the row. An archived thread comes back on its own when a newer message lands in it (`archivedAt` on the thread record).
- **The switcher (⌘K) searches message text, current agent only** (Cameron, 2026-11-26). Today it scans the messages the host already holds in memory (`AgentStore.searchThreads`); no index of message text is written anywhere. Cameron wants **semantic search** later, which needs an embeddings index: where it lives and how it stays derived from the PDS and private is **not decided**.

## Other features

- **Voice messages** (v155): composer mic → Whisper large v3 on Together, billed at cost + 5% (`src/transcribe.ts`). Also `ai.languid.voice.transcribe`.
- **Inference API** `ai.languid.model.complete` for outside clients: speed `asap` runs synchronously on Together; `balanced`/`flex` run on Sail Research in the background (poll `getCompletion`). List price + 5%. Docs: /docs/api.
- **Messages from Languid**: product notes Cameron sends to owners' Notifications page from /admin/messages ([ops.md](ops.md)). What's new stays the changelog.
- **Copy buttons** on preformatted blocks: icon + "Copy"/"Copied". A reply copy button sits beside 👍/👎. 👍/👎 notes save an eval case in the agent's own space.
- **Standards** (Cameron, 2026-11-24): owners see evals as "Standards" ("Your agent's standards"): the agent menu, page (`/agents/<name>/standards`, old `/evals` paths redirect), chat 👍/👎 "Save as a standard", and the user docs. Code identifiers, the `ai.languid.eval.*` lexicons, the `languid eval` CLI, `/evals/save` and the developer doc (`docs/evals.md`, served at /docs/evals) keep "eval".
- **Check against standards** (Cameron approved, 2026-11-24; button removed from Settings, Cameron, 2026-11-25: "should not be here". The routes stay: `action=model|prompt` with `check=1`, `check-start`, `check-apply`, and `/settings?check=<run>`, for a later "Check against your rules" elsewhere): it runs the gate cases once each (`CHECK_TRIALS`, src/standards-check.ts) on scratch forks with the new model (`model`) or prompt (`changes.systemPrompt`), then shows "Passes N of M" with failing names (held-out ones only counted), Switch anyway / Keep current. It's an ordinary owner gate run, so Switch reads the change back from the run record. On Languid credit the confirm page shows an estimate (typical turn per step, plus markup, judge excluded). Refused when the agent's trials today plus the check's would pass its daily budget (owner runs themselves don't count toward it). Refused when there are no gate cases.

## Inbox: repeated asks (2026-11-27)

Identical waiting asks (same agent, tool, arguments, computer, MCP server and Machine; same thread for chat asks) show as one Inbox card with a count ("7 runs are waiting on this"), and Allow, Always allow or Deny answers every request behind it (`groupApprovals` in `src/inbox-page.ts`). Each request stays its own record on the PDS. Tool questions (elicitations) are never merged. The Machines list tags a Machine with how many runs wait on the owner.
