# languid roadmap

For the December 1 release gates, use [the release-readiness task board](docs/release-readiness.md). The feature checklist below is older and is not evidence that a release gate has passed.

What's left to build, measured against the [design](docs/design.md). Last updated 2026-11-14.

## Where things stand

Working today, on a local dev stack and on the hosted service at [languid.ai](https://languid.ai):

- Each agent is its own atproto account. Its space belongs to its owner's own DID (`at://<owner DID>/space/ai.languid.space.agent/<name>`), a memberspace with the owner and agent as read/write members.
- Blocks, threads, messages, summaries, tool calls, tool results, background jobs, config, tool definitions and computers are `ai.languid.*` records in the agent's space.
- The languid service (`languid serve`) is the only reader and writer of agent records. It compiles each request's context from records, records turns, places and executes tools, and serializes writes per agent.
- pi is the client (`packages/pi-languid`): it gets its context from the service, records every turn, and streams model calls through the service.
- Headless runs (`languid run`) and service-side runs (`ai.languid.agent.run` / `getRun`) on pi-agent-core.
- Runners execute pi's built-in tools on the owner's computers, dialing out to the service, with owner approval for `bash`, `edit` and `write`.
- Owners sign in with atproto OAuth, from the CLI or a browser. The hosted service has open sign-up (new owners buy credit or connect a model first), invite links, rate limits and per-owner model budgets.
- Owners can chat with their agents in the browser (`/agents/<name>`), approving computer tool calls there.

## Suggested order

1. Move the hosted service to the Spaces beta, after Dec 1 (section 1, Hosted service). Time-bound: the alpha PDS has no supported future.
2. Work items (section 4): pending model turns and tool calls, derived from records, that any worker can claim.
3. Schedules, as a source of work items.
4. Easy self-hosting: the service alone against your own PDS.
5. Installing the CLI without a checkout.

## 1. Using it

- [x] **Computers** (Nov 10–12). Runners long-poll the service with their own token and listen on nothing, over a tailnet or plain HTTPS. One-time invite codes to join; `languid computer setup` registers a computer and runs its runner as a systemd user unit. Tool calls run at most once.
  - [ ] Install languid on a new computer without a git checkout: a build step and a published package. No launchd unit for macOS yet.
  - [ ] The service has no agent list, so `languid chat` remembers the last agent instead of offering a choice.
  - [ ] Agents created after a computer joined don't get its record; re-invite, or copy computer records into new agents.
- [x] **Chat in the browser** (Nov 13). `/agents/<name>` lists an agent's threads and talks to it through service-side runs, streaming the reply and asking in the page before each `bash`, `edit` or `write`.
  - [x] Pick the agent's model from the service's models (saved to its config, for every client).
  - [x] Pick the computer the agent works on (the session's computer), or any computer. No working directory yet: calls start in the computer's home.
  - [ ] Approvals are one at a time: no "yes for this tool this session" or "always" as pi offers.
  - [x] Markdown in replies (rendered in the page, as DOM nodes only).
  - [x] Images can be pasted or dropped in, and show over the message.
  - [ ] Thinking isn't shown.
  - [ ] When a turn has a call waiting for approval, the read-only calls in the same turn wait too.
  - [ ] Creating agents and joining computers still need the CLI.
- [x] **Background jobs** (Nov 12). A `bash` command still running after 10s keeps running as a job: the call returns its id, `<jobs>` lists it, and its end is recorded (`ai.languid.tool.job`), even if it ends while the runner is down. `job_stop` kills one.
  - [ ] Wake the agent when a job ends: a notification in the thread that starts a turn, delivered to an attached pi session if there is one, otherwise a service-side run (needs a per-agent lease).
  - [ ] If the service restarts between a call yielding and returning, the job is never recorded: its end report is held in memory for a record that never comes.
- [x] **Sign-in and per-owner scoping** (Nov 12). `languid login` and browser sign-in with atproto OAuth; sessions tied to a DID; every method scoped to the caller's agents, computers and runs. The grant also covers creating the owner's agent spaces, so `languid agent create` works for any signed-in owner.
  - [x] Landing page, browser sign-in, rate limits, and the installation token restricted to the host and tailnet on a public service (Nov 12).
  - [x] Invite-only sign-up and per-owner model budgets (Nov 13): `languid admin invite-owner` makes a one-time link; the invitee picks a handle and gets an account on the service's PDS.
  - [ ] Per-owner model keys: model calls use the service's credentials for everyone, within budgets.
  - [ ] Agent and computer names are unique per service, not per owner.
  - [ ] An owner on another Spaces PDS: should work (the space lives on the owner's PDS, the agent's records on the service's), not tried. From Dec 1, Bluesky's own PDSes run Spaces, so most Bluesky users could sign in once the scope and lexicon resolution are checked against the beta.
- [x] **Hosted service** (Nov 10–13). PDS at `pds.languid.ai` on the real PLC, `name.languid.ai` handles, invite-only with crawlers off; the service public at https://languid.ai. See [docs/hosting.md](docs/hosting.md).
  - [ ] The hosted PDS is the Spaces alpha; volume snapshots are its only backup.
  - [ ] **Move to the Spaces beta** (from Dec 1). Bluesky says the alpha's migration to beta won't be smooth. Proposed in [decisions](docs/decisions.md) (2026-11-14): ask Bluesky for a supported path first; otherwise a new beta PDS beside the alpha one, agents and the installation owner moved by account migration, spaces made again and their records copied one at a time (generalizing `src/migrate.ts`), and invited owners moved on their next sign-in.
- [ ] **Easy self-hosting.** Languid doesn't ship a PDS (Cameron, 2026-11-27). `selfhost/install.sh` runs the service in Docker against a Spaces PDS you already run ([docs/self-hosting.md](docs/self-hosting.md)). Still to do:
  - [ ] publish the slim image (`deploy/selfhost/Dockerfile`, `just publish-image`) to `atcr.io/languid.ai/languid` once `ATCR_APP_PASSWORD` exists, and have the installer pull it by default;
  - [x] an existing account as the installation owner (`languid init --existing`, app password), and more admins with `LANGUID_ADMIN_DIDS`.
- [ ] **Lexicons.** Record shapes exist only as TypeScript (`src/records.ts`). Needed: JSON lexicon schemas for every `ai.languid.*` record and XRPC method, published with DNS TXT records for each NSID group, and validation on write.

## 2. Memory

- [x] **Compaction and summaries** (Nov 11). Before a model call that would come near the context window, the service summarizes older messages into an `ai.languid.conversation.summary` record. Rolling summaries, recent turns kept whole, a memory-pressure warning so the agent saves to its blocks first, and pi's `/compact` routed to the service.
  - [ ] Check summary quality on a real model's long thread.
  - [ ] Token counts are estimates (chars / 4, or the provider's count from the latest turn); no tokenizer.
  - [ ] A cheaper summarizer model as a config option.
- [ ] **Conversation search and archival memory.** A crude form exists (Nov 12): `ai.languid.memory.searchRecords` in scripts matches fields exactly and searches substrings over the agent's own records, in memory. `ai.languid.memory.passage` records exist (Dec 3, written by Letta imports), but nothing searches them yet: they aren't loaded with the agent, so `searchRecords` doesn't see them. Still needed: search tools over messages and passages, and a derived index (full text plus embeddings), rebuildable from records.
- [ ] **Schedules and background runs.** `ai.languid.run.schedule` records (interval, cron or one-off; prompt; thread; enabled) and a scheduler that starts runs. Once work items exist, a schedule creates a pending model turn instead of starting a run itself. Step-count and compaction triggers drive background runs that tidy and consolidate blocks.
- [x] **Helpers.** `task` runs the agent on a child thread, as many as it needs, until each finishes, and returns its reply ([docs/agents.md](docs/agents.md)).
- [ ] **Messaging other agents.** An agent creates a space, shares it with another Languid agent, and writes the message there as a user message. Paying to run someone else's agent logs a payment, with allowlists.
- [ ] **Shared blocks and multiple agents.** A shared space type (`ai.languid.space.shared`) several agents belong to. Subagents shipped Nov 20 as helper threads of the same agent (`task`, above).

## 3. Portability

- [x] **Owners are the authority of their agents' spaces** (Nov 12). `languid admin migrate-authority` moves agents created under the earlier per-owner or per-agent authority accounts.
  - [ ] A command to delete an old space and its authority account once an agent has moved.
- [ ] **Export and import.** Move an agent to another host: its public repo as a CAR, plus its space through the alpha's `getRepo` / `importRepo` and `exportSpaceMeta` / `importSpaceMeta`. Bring-your-own PDS through scoped OAuth.
- [ ] **Space-credential reads.** Each member reads only its own repo in a space; reading another member's needs the delegation token → space credential → signed request flow (`@atproto/space`). Until then:
  - `ai.languid.computer.node` records live in the agent's repo, not the owner's;
  - user turns are written into the agent's repo, with the sender's DID in `author`;
  - the owner can't read the agent's records as themselves.

## 4. Robustness

- [ ] **Work items: pending work any worker can claim** (see [design](docs/design.md#work-items), [decisions](docs/decisions.md) and [economics](docs/economics.md)). Pending is derived from which records exist; no status field is ever updated. Today only tool calls can be pending, the job queue and in-flight set are in-memory maps in `src/hub.ts`, and only registered runners can take work. Needed:
  - **pending, derived**: a tool call is pending while no `ai.languid.tool.result` names it; a model turn is pending while its thread ends in a user message or a complete set of tool results. Writing the output is the completion, in one write;
  - a **latency class** on the tool call or message, set when it's created and never changed;
  - `claim` and `complete` XRPC methods that generalize `ai.languid.runner.poll` / `.result`, so a runner, a serverless function or a cron job are the same kind of client. The service stays the only writer, orders work per thread, accepts the first result for an item and refuses later ones;
  - **leases in the dispatcher**, not in the PDS (the Spaces alpha has no compare-and-swap). A restart loses them: model turns are redelivered; a tool call isn't, so the service writes one claim record, created once and never updated, before handing a tool call out, and a claimed call with no result stays at-most-once unless the tool is declared replay-safe;
  - a **pending index** in the dispatcher, derived from records and rebuildable;
  - model turns that run as one step (compile context, one completion, persist, dispatch tool calls), holding nothing in memory between steps, so a worker can drain the queue and exit;
  - the interactive path on the same records, claimed immediately by the service;
  - per-owner counts of completed items, tokens and runner-seconds.

  This replaces the in-memory run bookkeeping, so it covers the next two items.
- [ ] **Runs survive a service restart.** Run status and event logs are in memory; the records survive, the bookkeeping doesn't.
- [ ] **Crash recovery for tool calls.** A runner that dies mid-call leaves a call with no result. Context compilation marks it "interrupted", but nothing retries it. Tools declared replay-safe could rerun; others return an interrupted error.
- [ ] **Placement.** `preferred` mode and capability matching aren't enforced. A call pinned to an offline computer fails.
- [ ] **Custom tools.** Tools are hard-coded in `src/tools.ts`; `ai.languid.tool.definition` records are written but never read. Needed: tools defined by records, and MCP servers configured per runner. Proposed: computers declare their tools when they connect ([connectors](docs/connectors.md#3-computers-bring-their-own-tools)).
- [ ] **More script methods.** Next: AppView queries (`app.bsky.*`) and backlinks, writes to the agent's public repo behind owner approval, computer tools inside scripts, methods generated from lexicons resolved over the network, a CLI to edit an agent's policy. Pin DNS answers for network reads, so rebinding can't reach a private address.
- [x] **Images.** Images pasted or dropped into the web chat, or sent on Discord, are blobs in the agent's space (`com.atproto.space.getBlob` reads them) and replay into context.
- [ ] **Attachments.** Other files still go as links (Discord) or not at all.

## 5. pi-languid

- [ ] `languid run -c` and `agent.run`'s `continue` pick the newest thread by creation, not the most recently active one.
- [ ] pi auto-compacts its own session file on long chats, which wastes model calls because the context comes from the service. Disable it, or hook it to languid's compaction.
- [ ] AGENTS.md files and pi skills don't reach the model, because languid replaces the system prompt. Decide whether any should be passed through.
- [ ] Publish as an installable pi package instead of `pi -e ./packages/pi-languid`.

## 6. Connectors

Proposed in [docs/connectors.md](docs/connectors.md): a Discord bot, built on an SDK that the next connector can reuse.

- [x] `via` is an open label, so a connector can name itself (Nov 14).
- [x] One run per thread, threads at the same time, with steering; `AgentBusy` is gone. A client key on each message (`clientMessageId`) so a resend never starts a second turn (Nov 14).
  - [ ] Rebuild each thread's queue from records after a restart.
  - [ ] Park a thread waiting on an approval.
  - [ ] Let the web chat send into a thread while its run goes.
  - [ ] pi's place: the worker for its thread, or a client that sends through the queue.
- [ ] Returning a result is the approval; an `ai.languid.tool.approval` record carries the owner's yes when it's given somewhere other than where the call runs. A thread waiting on one parks; the agent's other threads carry on.
- [ ] Computers declare their own tools (see Custom tools above).
- [ ] App passwords for one agent and a fixed list of methods.
- [ ] Senders on other platforms, vouched for by a connector; the owner links their own accounts.
- [ ] `packages/languid-sdk`, with no pi dependency.
- [ ] The Discord bot, ported from the Letta example, then threads that coordinate others.

## 7. Housekeeping

- [ ] CI.
- [ ] Unit tests below the end-to-end tests (`test/e2e.test.ts`, `test/server.test.ts`).
