# Connectors and the SDK (proposal)

How languid should connect to services outside itself, starting with a Discord bot, and what has to change in the service first. Proposed 2026-11-14. Only the first small piece is built: `via` is an open label ([decisions.md](decisions.md)). The rest is design, not code.

**Shortcut built 2026-11-15: Discord bots inside the service** (`src/discord/`). Rather than wait for the SDK, app passwords and vouched senders, the service itself connects to Discord. The owner makes a Discord application per agent, pastes its bot token on `/discord` and picks the agent; the token is kept in the service's `state.json`. The bot answers only the Discord account that owns its application, so every turn is truthfully the owner's (`via: "discord"`). Each DM, channel or Discord thread maps to its own languid thread (`routes`, in state for now); in a server it answers when mentioned, and follows a Discord thread once it's talking there. A message is a run like a web chat message (approval `ask`), its text is posted back, and calls that need approval get Allow / Deny buttons only the owner can press. Not yet: Discord tools for the agent (proactive posting), other people talking to it, and moving the bot out of the service onto the SDK described below.

## The goal

Cameron wants to reach his languid agents on Discord, and to manage work there across threads, with one thread coordinating others. The Discord bot is the first app to connect languid to an outside service, so it should be built on something SDK-shaped that the next app can reuse, as the Letta Discord bot example was rebuilt on the Letta Agent SDK.

The bot shouldn't be a special case. It does two ordinary things:

- **It's a client.** It sends turns into the agent's threads on behalf of the people talking in Discord, and reads back what the agent does.
- **It's a computer.** It runs tools the agent can call (`discord_send_message`, `discord_react`, …), the way a runner on a laptop runs `bash`.

Each needs a change in the service. Together they move languid off being built around pi (Cameron: "right now we're very pi-centric, and I don't want to be").

| piece | today | proposed |
| --- | --- | --- |
| [Work queue](#1-one-queue-per-thread) | first slice built: one run per thread, threads at once, steering, client keys | one queue per thread, derived from records; an agent's threads run at the same time |
| [Approvals](#2-the-result-is-the-approval) | an in-memory wait inside a run, answered only from the web page or pi | returning a result is the approval; a separate record only when the owner approves somewhere other than where the call runs |
| [Tools](#3-computers-bring-their-own-tools) | a fixed catalog in `src/tools.ts`; runners run pi's built-ins | each computer declares its tools when it connects |
| [Credentials](#4-app-passwords-for-an-agent) | the owner's session token, or the installation token | app passwords the owner mints for one agent and a few methods |
| [Senders](#5-people-without-atproto-accounts) | every turn's sender is the signed-in caller's DID | a connector can vouch for a sender on another platform |
| [SDK](#6-the-sdk) | `LanguidClient` in `src/client.ts`, tied to pi's types | a package with no pi dependency |
| [Discord bot](#7-the-discord-bot) | none | a port of the Letta example onto the SDK |

## 1. One queue per thread

**Built (2026-11-14), first slice.** Each thread has one run at a time and an agent's threads run at the same time; a message into a busy thread joins its run, with steering; `contextEnd` keeps late messages in order; `clientMessageId` dedupes; each run holds one of the owner's model streams ([decisions.md](decisions.md)). Still to do from this section: rebuilding queues from records after a restart, parked threads, sending from the web chat while a run goes, and pi's place.

**Before.** An agent could have one service-side run at a time: `startRun` refused a second with `409 AgentBusy` (`activeRuns`, keyed by agent), and wakeups skipped an agent while it had one. Underneath, the service kept one harness per agent, with one set of run hooks and one abort for the whole agent. A Discord bot hearing from two channels at once would have got `AgentBusy` for one of them.

**Proposed** (Cameron: "agents are designed to be massively concurrent, and we have threads as a concurrency primitive"). Each thread has its own queue, and an agent's threads run at the same time. A thread runs one turn at a time; work that arrives for it meanwhile is queued, not refused. The queue works the same way for every source of input, as Letta's App Server does for each conversation.

This is what [Identity](https://github.com/just-cameron/identity) means by one queue: one execution path, not one serial line. Its runtime contract says every turn "enters the same policy and lifecycle contract", and that "concurrency must be explicit and bounded, with serialization where shared conversation or file mutations require it." Its daemon keys each queue by agent and conversation (the queue it vendors from Letta Code), and its clients (terminal, desktop, web, Signal, Telegram) only attach and send; none runs a turn loop of its own.

- **Pending is derived from records**, as the [work items design](design.md#work-items) says and as wakeups already do. A thread has work to do when it ends in a user message, a wakeup without a response, or a complete set of tool results. Nothing records a status, so a restart loses nothing: the service lists pending threads again.
- **The message record is the admission.** A sent message is accepted once its record is written, and the reply says so. A client can send its own key with a message (`clientMessageId`; the bot uses the Discord message id): sending the same key and text again returns the first record instead of a second turn, and the same key with different text is refused. Identity's contract asks for the same, so a dropped connection or a redelivered Discord event never starts two turns.
- **Each thread's queue has one worker**, which runs a turn and writes that thread's messages, calls and results in order. Nothing else writes them, so a thread's own records need no lock.
- **Records threads share still need serializing.** Blocks, the config, computer permissions and computers are the agent's, not a thread's, and two threads can edit one block at once. The Spaces alpha has no compare-and-swap, so the service keeps serializing those writes. It already holds its per-agent lock only for a write, never for a whole turn; it can narrow to one lock per record later. Each model request compiles blocks fresh, so one thread's edit shows up in the other's next request.
- **Steering within a thread.** Letta's App Server "steers, it doesn't queue": before each model request in a turn, it adds whatever arrived for that conversation since the last one. Copy that, which matters in a busy Discord channel: three people talking at once becomes one turn that sees all three, not three turns.
- **Parked threads.** A thread whose call is waiting for the owner isn't runnable (see [approvals](#2-the-result-is-the-approval)). Only that thread waits; the agent's other threads carry on.
- **Stopping** a turn ends it with an aborted assistant message. Queued input for that thread stays queued; Letta holds it until the user's next message, which is worth copying.
- **Limits** are per owner, as now (budgets, concurrent model streams), not per agent.

What has to change: run state, hooks and abort move from the agent's harness to each thread's turn, and `activeRuns` is keyed by thread. `busyThread` already refuses a pi write to a thread with a service-side run on it, so the per-thread rule exists in one place already.

What the caller sees: sending a message returns at once with where it went (`started` or `queued`, as Letta's `input_accepted` does), and the events to follow.

The queues are in the service's memory, rebuilt from records at startup. A pending index can replace the record scan later as a cache, as [routines.md](routines.md) says.

**pi's place.** pi runs the agent loop itself: it fetches context, streams the model call through the service, and records each message. Two ways to fit it in:

- pi attached to a thread is that thread's worker while it's attached, and the agent's other threads are unaffected.
- pi sends its input through the thread's queue and watches the events, like any other client. This is Identity's rule ("never a second loop from TUI / prompt / web"), and it's the one that gets languid off being built around pi. What it costs is local inference (2026-11-14 decision), which runs on pi's own model. That can come back as a computer offering a model rather than a tool: the service sends the thread's model step to it, as the work items design already expects of a worker on the owner's computer.

The second is the better end state; the first is less work now. To decide.

## 2. The result is the approval

**Built (Nov 18): the question and the answer are records.** When a service-side run asks, it writes an `ai.languid.approval.request` (the thread, a strong ref to the `ai.languid.tool.call`, the tool or XRPC method, its arguments and `call_intention`, the computer, the always-allow rule on offer, and `expiresAt`, 5 minutes on). The owner's answer is an `ai.languid.tool.approval` under the request's own record key (the request and call refs, `approved`, `always`, `by`, `via`), written by the service for the web chat, Discord and the XRPC method `ai.languid.approval.answer` alike, all through one function; `ai.languid.approval.list` lists the open ones, and `agent.run` takes `approval: "ask"`, so any client can answer mid-run. A request is open while it has no answer and hasn't expired; a late or second answer is refused (`NotWaiting`). The run's in-memory waiter is now only how it hears of the answer. A tool call waiting on an open request outlives a restart: it isn't counted as interrupted, the new process gives its thread a run that waits with it, and the answer runs the call (or denies it) and lets the agent go on. A script's own asks (`approve` in its policy) don't survive one, since the script itself stopped. Where this differs from the proposal below: a denial is an approval record too (`approved: false`) as well as the error result, so the record says who said no and where; approvals expire; and the service still runs the call itself, so runners don't check approval records. For computer tools, Pi still asks in its own UI and calls `ai.languid.tool.execute` with `approved: true`, writing no approval record. For individual XRPC methods that need approval, interactive Pi uses the service's request and answer records. Its questions last only while the tool stream is live. See decisions.md, Nov 18; for app developers, [Approvals for apps](site/approvals.md).

**Proposed** (Cameron: "pending approval just means that there is no client that is willing to execute the work"; "a client choosing to return tool results is the approval"). A tool call is pending while it has no result. Whoever returns the result has approved the call: a computer that runs it and returns its output said yes, and a client that returns an error saying the owner declined said no. One write completes the call, and the thread becomes runnable again. Nothing else is needed when the one who decides is the one who runs:

- pi asks you, then runs the call on your computer and returns the result;
- the tool doesn't ask (`read`, `ls`, `discord_react`);
- the owner always allows the tool on that computer (`ai.languid.computer.permissions`, a standing approval, as now).

**When a separate approval record is needed.** Often the owner decides in one place and the call runs in another: you tap a button on Discord, and `bash` runs on your laptop's runner. The runner can't tell by itself that you said yes, and your yes has to exist before any result does. Something has to carry it from Discord to the runner. Today that's a callback held in the service's memory. The proposal makes it a record, `ai.languid.tool.approval`: the call's URI and CID, who approved it (a DID), the client (`via`), and when. A runner runs a call that asks only if a permission rule or an approval record covers it, and the result names the approval it ran under.

Why a record, and not just an XRPC method the service remembers:

- **Different authors.** The approval is the owner's act; the result is the computer's. Keeping them apart says who did what: the owner said yes through Discord, the laptop ran it. Once members can read each other's repos in a space (the roadmap's space-credential reads), the owner's approval can live in the owner's own repo, signed as them, while results stay in the agent's.
- **It survives.** A restart, a closed page or a dropped connection doesn't lose it. Identity's Telegram buttons, like languid's web chat today, answer a live request held in memory: they expire after ten minutes and stop working on a restart. The bot can show a waiting call to someone who opens Discord an hour later, and an approval given then still reaches the runner.
- **Any client.** A Discord button, the web chat or pi can approve a call that another one is showing, through one method.

Only the service writes approval records, and only for the owner's session or a credential allowed to approve (see [credentials](#4-app-passwords-for-an-agent)). An agent's scripts can't, since they can't write `ai.languid.*` records. A denial stays a result, not an approval record saying no, so the call is complete in one write. Whether an approval expires is an open question. The approval and decision events a run emits today come from these records instead.

This is part of the work items design: approving is letting a tool call be claimed, and the result is the completion.

## 3. Computers bring their own tools

**Today.** The catalog is fixed in `src/tools.ts`: harness tools (blocks, `xrpc`) that run in the service, and computer tools that are pi's built-ins (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`), run by every runner with pi's implementations. `ai.languid.tool.definition` records are written once when an agent is created (`manager.ts`) and never read.

**Proposed.** A computer declares its tools when it connects: name, description, JSON schema, whether a call asks for approval by default, and whether it's safe to replay. The service writes them as `ai.languid.tool.definition` records, compiles each model call's tool list from those records, and places each call on a computer that offers the tool.

- pi's built-ins become the set a pi-based runner declares, no longer the definition of a computer tool.
- Harness tools stay in the service.
- Every declared tool still gets `call_intention` first, added by the service.
- A tool named by more than one computer must have the same schema on each; the second computer to declare a different one is refused. When several offer a tool, the call names one (`computer`, as now) or the service picks.
- A tool from a computer that's offline stays listed, so the model knows it exists, and a call to it waits until the computer comes back.

Proactive posting falls out of this. A scheduled wakeup run can call `discord_send_message` even though the bot didn't start it, because the bot is a computer serving that tool, not the client that sent the turn.

This covers the roadmap's "tools defined by records". MCP servers configured per runner fit the same shape: a runner declares the tools its MCP servers offer.

## 4. App passwords for an agent

**Today.** Clients call the service with the owner's session token (from `languid login`) or the installation token. A bot holding either could do anything the owner can.

**Proposed** (Cameron: the bot should act as the agent or with authority delegated over it, through app passwords minted for one purpose). The owner mints an app password from the web or the CLI:

- for one agent;
- with a name (`discord`) and a fixed list of methods, picked from a preset (a Discord preset: send turns, read events, approve if allowed, serve tools as a computer);
- shown once, kept as a hash in the service's state as runner tokens are, listed, and revocable.

One password covers both halves of a connector: its XRPC calls and its computer's polling.

It's a languid credential, not a PDS app password for the agent's account. A PDS app password can't be limited to certain methods, and it would let the bot write to the agent's public repo. The service, not the PDS, is the writer anyway. Later the service can also accept atproto service-auth tokens, whose `lxm` field binds a token to one method, or OAuth permission sets, so the password's shape (an agent, a list of NSIDs) should map onto those.

## 5. People without atproto accounts

**Today.** A user turn's `author` is the signed-in caller's DID, and the envelope's `relation` is worked out from it (`owner`, `self` or `other`). Discord users have no DID. If the bot calls as the agent, every Discord message would look like it came from the agent itself.

**Proposed.** A connector credential may vouch for a sender on another platform. The message record gains an optional `sender`: the platform, the user's id there, and their display name. The service sets it only for credentials allowed to, and `author` stays the credential's principal. The envelope shows it:

```
<message via="discord" platform="discord" user="123456789" name="cam" relation="other" vouched="connector" …>
```

The `<messages>` section tells the model that identity is vouched for by the connector, not proven by atproto.

The owner can link their own accounts on other platforms in the agent's config (only the owner writes it), and turns from a linked account show `relation="owner"`. That's also who the bot lets approve calls.

## 6. The SDK

A package in this repo (`packages/languid-sdk`), with no dependency on pi. `LanguidClient` is the starting point, but it imports pi-ai's message types, mixes admin methods in with agent methods, and isn't packaged.

```ts
const languid = new Languid({ url, password })
const scout = languid.agent('scout')

const thread = await scout.thread(rkey)            // or scout.newThread(title)
const sent = await thread.send(text, { via: 'discord', sender: { platform: 'discord', id, name } })
for await (const e of sent.events()) {
  // started | queued | text | tool_call | tool_result | approval_needed | done
}

await scout.approve(callId)                        // writes an approval record; the computer then runs it
await scout.deny(callId, 'not now')                // writes the call's result: an error saying no

languid.serveTools('discord', [sendMessage, react, readHistory, createThread])
```

- **Events are read by polling with a cursor**, as `getRun`'s `since` works now (Cameron: stick with polling). Bluesky's [sync service for Spaces](https://atproto.com/blog/space-sync) (a prototype as of 6 November, rolling out over the following weeks) replays from a cursor, then follows live, so switching to it later changes the transport, not the SDK.
- **A thread is the conversation.** Apps keep thread rkeys, as Letta apps keep conversation ids.
- **Names follow Identity's SDK** (`@identity/sdk`, which keeps the Letta Agent SDK's shape over its own daemon) where the ideas match, so an app moves between them easily: create or resume a session, `send()` returns once the input is accepted, a stream ends at the turn's result, `abort()` asks the service to stop rather than proving nothing happened.
- **Clients name themselves.** `via` is the client's kind, an open string, as in Identity's client envelope ("New kinds are open strings — do not add a closed enum"). Identity's envelope also carries a name and version; languid can add them the same way.
- **Tools** have Letta's shape: `{ name, description, parameters, execute(args, ctx) }`, where `ctx` names the agent, thread and call.
- No required `canUseTool` callback. A tool the app serves itself is approved by running it; for a call that runs elsewhere, any client with the right credential can approve or deny it, and the SDK exposes waiting calls as events. A `canUseTool`-style callback can be sugar over those events, for apps ported from Letta or Identity.

## 7. The Discord bot

A port of the [Letta Discord bot example](https://github.com/letta-ai/letta-discord-bot-example), whose core doesn't import discord.js and whose `docs/porting.md` describes porting it. Keep its gateway, ingress (allowlists, dedupe, debounce), renderer and commands. Replace its Letta bridge with one on the SDK.

- **Routes.** Each Discord channel, thread or DM maps to a languid thread on the same agent, so all of them share the agent's blocks. The bot keeps the mapping (SQLite, as Letta's does) to begin with. Later it belongs on the thread record, so another bot or host can pick it up.
- **When it answers.** A mention in a server channel opens a Discord thread, and the bot follows that thread without further mentions. Open channels answer everything. DMs are off, allowlisted or open. Bots are ignored by default. All as in the Letta example.
- **Replies.** Typing while the agent works; the first text posted, then edited as more arrives; split at 1,990 characters with code fences balanced.
- **Reply modes.** "relay" posts the agent's text. "tool" posts only what the agent sends with `discord_send_message`, so it can stay quiet in a channel it watches.
- **Approvals.** A card with buttons for each waiting call. Only the owner's linked Discord account can answer: allow writes an approval record for the computer that runs the call, deny writes its result.
- **Tools** it serves as a computer: `discord_send_message`, `discord_react`, `discord_read_history`, `discord_send_file`, `discord_create_thread`.
- **No double turns, no double posts.** Identity's Telegram client keeps a private journal: each input and each outgoing send is written and fsynced before inference or the network, a duplicate input never starts a turn, and a send whose outcome is uncertain stops the bridge for the owner to reconcile rather than retrying. Here the records do most of that. An input's Discord message id is its `clientMessageId`, so redelivery is harmless. A post is a tool call, run at most once, whose result records the Discord message id. The bot only needs its own record of route mappings and of sends in flight.
- **One instance per bot token.** Discord lets several processes connect with the same token, and each would answer. The bot takes a lock and refuses to start beside another, as Identity's Telegram client refuses a competing poller.
- **Owner-only to begin with**, as Identity's Telegram client is: the owner's linked account, in DMs and allowlisted channels. Other people come with vouched senders.

**Threads that coordinate others.** The channel where people talk to the agent is its coordinating thread. `discord_create_thread` opens a Discord thread and a languid thread with a brief, and queues the brief as that thread's first input. When the thread finishes, a wakeup in the parent thread reports back. That's a new kind of wakeup: today's job wakeups record the thread that started the job (`sourceThread`) only as provenance, and answer in a thread of their own. The agent can read its other threads with scripts already. Each thread has its own queue, so they all work at once, sharing the agent's blocks. Several agents working together waits for shared spaces.

## Order of work

1. One queue per thread, derived from records, with steering and client keys for each message. Run state moves from the agent's harness to each thread's turn, and `AgentBusy` goes away.
2. Results as the approval, approval records where the owner approves somewhere else, and parked threads.
3. Computers that declare their tools.
4. App passwords, and vouched senders. Independent of 3.
5. The SDK.
6. The bot, then thread coordination.

## Open questions

- **pi and the queue**: the worker for the thread it's attached to, or a client like any other (above).
- **Steering limits**: how much new input one model request takes, and whether a stopped turn's queued input waits for the next message, as Letta does.
- **Stale approvals**: whether an approval expires, or stops applying once the thread has moved on.
- **Approvers besides the owner**: Discord server admins, say. Would need a delegate list the owner writes.
- **Tool name collisions** across computers, beyond refusing different schemas.
- **Where route mappings live**: the bot's database, or the thread record.
- **Local inference without pi's loop**: a computer that offers a model, so a thread's model step can run on the owner's computer.
