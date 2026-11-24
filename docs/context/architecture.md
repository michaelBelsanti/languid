# Architecture decisions

The system design is in [../design.md](../design.md). This page holds Cameron's architecture rules and facts learned the hard way.

## Rules

- **The PDS is the source of truth for agent state.** Any database or index must always reflect the PDS: derived and rebuildable. Logging should use the PDS as much as possible.
- **Privacy.** The only public data is the links between agents and owners (DIDs: `agent.owner`, `agent.link`) and agent identity (handle, Bluesky display name). Everything else (owner profile and preferences, config, memory, chats, tool runs, run records, etc.) goes in private spaces (Cameron, 2026-11-19). Free text about an owner must never land in a public record.
- **Scale to zero.** Services cold-start and scale to zero, except critical ones. The PDS stays always on. Use Modal for compute and sandboxes (2026-11-18). Keep infra low-cost and easy (Neon was rejected).
- **Agent memory changes must be undoable.** Cameron rejected a `block_delete` tool; agents unpin blocks instead.
- **Keep dependencies lean.** For example, the Linux tray uses a small in-repo D-Bus client (`src/dbus.ts`) because `dbus-next` was unmaintained with 8 dependencies.

## Host

- The web app is server-rendered from `src/web.ts` (plus page modules such as `src/home-page.ts`). The host is the Fly app `languid-nimbus`, on a shared 1 CPU / 1 GB machine. The PDS is `languid-pds`. The Fly runner is suspended and Modal turn workers are paused to save money. All deploy recipes build with `--depot=true` so no Fly builder (and its 50 GB disk) gets created.
- **CPU budget.** On 2026-11-21 the host had 20-30 s stalls and ~90% CPU steal. The 30 s `tickWakeups` re-listed every agent's full history from the PDS each tick under the per-agent lock, so average CPU sat above the 6.25% shared baseline and burst credit never refilled. Fixed in 8695616 (v241): in-memory history, a full re-list only every 10 minutes outside the lock. Keep background ticks well under 6.25% of a core on average, and never re-list a full history from the PDS on a timer. Fly Prometheus metrics need auth; read `/proc/stat` through `fly ssh console` instead.
- **Stall detection** (v242, `src/health.ts`): loop lag, lock waits, slow XRPC, steal and CPU budget write ops events of kind `stall` and send Cameron at most one note an hour (on his Notifications page). Clients send `Languid-Attempt`/`Languid-Retried`/`Languid-Client` headers (`src/client-retry.ts`), logged as kind `client-retry`. Both show on /admin/control.
- **Restart auto-resume.** Server-owned chat commits the first user message and a private `ai.languid.run.chatIntent` together. The host volume keeps a bounded admission ledger for active runs, and the service authenticates their checkpoints. At boot, list intents only for admitted agents and load transcripts for work that passes both checks. Never restore a tool approval from private-space membership alone. Resume from recorded results and mark missing outcomes unknown. Open approval requests still wait for their owner. Pi, Task children, and Machines have separate owners. Older `state.pickups` notes are still read during rollout. A chat message still in the editable in-memory queue has not been persisted and does not survive an abrupt stop.
- The runner is account-agnostic: one runner serves every signed-in account.

## atproto Spaces

- Agent spaces are created under the owner's DID (`openAgentSpace` in `src/manager.ts`). `com.atproto.space.listSpaces` only lists spaces the account is authority of or has written to.
- The Spaces alpha renamed `spaceView.uri` to `space`. PDSls still read `uri`, so `deploy/fly/pds.Dockerfile` patches the PDS to send both. Remove the patch once PDSls reads `space`.
- **Private blobs work.** Upload with `com.atproto.repo.uploadBlob`; a space record that references the blob tethers it; read it with `com.atproto.space.getBlob`. Public `sync.getBlob` only serves blobs a public record references. This is access control, not encryption: the PDS operator sees the bytes. Chat images (paste, drop, Discord) are blobs in the agent's space, served to the owner at `/agents/<handle>/images/<cid>`.

## Records and auth

- **Approvals are records.** A call that asks writes `ai.languid.approval.request` in the agent's space; the answer (including a denial) is `ai.languid.tool.approval` under the same rkey. Web chat, Discord and `ai.languid.approval.answer` all answer through one function. Apps list open requests with `ai.languid.approval.list`. The Inbox (/inbox) lists every pending approval, including Machine requests.
- **Run history.** One `ai.languid.run` record per run in the agent's private space (service-only writes, counts and costs, no content; integers only since atproto has no floats). Shown on the agent's Activity tab and via `ai.languid.run.listRuns`. /admin must never read agent spaces; admin-wide counts should come from daily counts-only rollups into the ops space (not built yet).
- **App auth** (`src/service-auth.ts`): third-party apps call Languid through the user's PDS with `atproto-proxy: did:web:languid.ai#languid` and scoped OAuth (`rpc:<method>?aud=...`). Allowed methods are `APP_METHODS` (agent.run, agent.getRun, approval.list, approval.answer); extend that list and the docs together. Not yet tested end to end through a real PDS. `languid login` tokens stay for the CLI and pi.
- **Outbound service auth** (`src/atproto/service-proxy.ts`, v256): agents call external ATProto services through `ai.languid.xrpc.call` using their PDS session with `atproto-proxy` (default), direct `com.atproto.server.getServiceAuth` (`auth: "service-auth"`), or unauthenticated GET (`auth: "none"`). All remote endpoints are SSRF-checked (HTTPS, non-private, no redirects, never Languid's own origin); the policy floor blocks `com.atproto.{server,admin,identity,space,temp,repo}.*`, `tools.ozone.*` and `ai.languid.*`.
- **Sealed credentials.** Owner subscription tokens (ChatGPT, Grok) and channel data are sealed at rest (`src/sealed-credentials.ts`).
- **Agent URLs** use the full handle (`/agents/scout.languid.ai/...`) through one helper, `agentBase` in `src/web.ts`. Short names 301 to the handle form for the signed-in owner.

## Harness

- Languid builds on pi (`@earendil-works/pi-*`, five packages released in lockstep, roughly weekly). Bump all of them together in the root `package.json`, `packages/pi-languid/package.json`, `pnpm-lock.yaml` and `bun.lock`.
- **`call_intention` is required on every tool call** and must never be optional (Cameron, 2026-11-18). Tools are sent in strict mode (`src/strict-tools.ts`) where the provider supports it: OpenAI, ChatGPT plans, Claude, and Inkling 2 Small / DeepSeek V4.1 Flash on Together (pi-ai's catalog wrongly says Together lacks strict). If a provider refuses strict, the request is resent without it. Give new providers strict when they support it.
- **Idle compaction** (v198): summarize quiet threads before the prompt cache expires. On by default for hosted models, off for BYOK keys (Cameron, 2026-11-19: BYOK spend stays opt-in). Fires at ≥100K tokens, after ~3 minutes idle measured from the last model request. Every compaction re-sends the turn's exact request plus a "summarize" message so it reads from cache. Logged as ops kind `compaction`. Not built: per-thread opt-out UI.
- **Queued messages**: messages sent mid-run are held in memory and written before the next model request (`beforeRequest` hook); leftovers return to the composer when a run ends.
- **Memory "Correct" button**: sends the owner's correction to the agent in an ephemeral thread that is deleted when the run ends. Leftover ephemeral threads come from a restart mid-run.
- **Thread titles**: the first message of an unnamed thread starts an Inkling 2 Small title job (owner-wide setting, default on).
- **Work items** ([../work.md](../work.md)): `unfinished(records)` (`src/work.ts`) is the one rule for which threads have work left, from records alone so it works on any PDS. Machine runs take steps through `advance()` (`src/step.ts`) and lanes; no lane may charge more than list price +5% (Cameron, 2026-11-24). Leases (`src/leases.ts`) live in the service's memory. Any index of pending work holds pointers only (space, repo, rev, thread rkeys, kind), never record content (Cameron, 2026-11-24). The work index (`src/work-index.ts`, `work-index.sqlite` beside `state.json`, [../work.md#index](../work.md#index)) holds exactly that, is rebuildable, and lets the 10-minute repair read the space's op log since the stored rev instead of re-listing every history.
