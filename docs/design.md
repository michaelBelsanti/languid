# Design

What languid is, the principles it follows, and how the pieces fit. This describes the design as it stands; where the code doesn't do something yet, the section says so. Why individual choices were made is in [decisions.md](decisions.md); open questions and plans are in the [project context](context/README.md). Running it from a checkout is in [development.md](development.md).

## What it is

languid hosts agents on the AT Protocol. Each agent is its own atproto account, with its own DID and handle. Its state (blocks, conversations, tool calls and their results, configuration) lives as `ai.languid.*` records in a private [Space](https://atproto.com) that belongs to its owner. Tool calls run on the owner's own computers, through a small runner that dials out to the service. Inference goes to whatever model provider the service, or the owner, has keys for.

Because the state is records rather than rows in a private database, an agent isn't tied to the service that runs it. Another host, another harness, or the owner's own scripts can read the same records and carry the agent forward.

## Principles

- **Portability is the product.** An agent's identity, blocks and history live in records that move with it. No host is load-bearing.
- **The agent is a first-class account.** It authors its records under its own DID. The owner relationship is a link between two accounts, not a delegation.
- **Private by default.** Blocks, messages and trajectories go in a space. Only what the agent chooses to publish goes in its public repo.
- **The harness is replaceable.** Anything that can read the agent's space can run the agent.
- **Records are the source of truth; indexes are caches.** Search indexes and pending-work queues are derived from records and can be rebuilt from them.
- **Access control is not confidentiality.** The PDS host and every authorized reader see plaintext. Keys and secrets never go in records.

## Accounts and identity

- **Agents.** Each agent is an account on the service's PDS, created by the service's manager through the PDS's invite codes. Its handle is `<name>.<domain>` (`scout.languid.ai` on the hosted service).
- **Owners.** An owner is any atproto account on a PDS that runs Spaces. They sign in to the service with atproto OAuth. On the hosted service, invited people get an account on its PDS through a sign-up page.
- **The link.** The agent's public repo holds `ai.languid.agent.owner`; the owner's repo can hold `ai.languid.agent.link`, so either side can prove the relationship. (A signed-in owner's repo doesn't get the link yet: the OAuth grant doesn't cover their public repo.)

## Spaces

Each agent has one [space](https://atproto.com/blog/the-spaces-public-beta-is-now-live) (atproto Spaces, in public beta), of type `ai.languid.space.agent`, at `at:space/<owner DID>/ai.languid.space.agent/<agent name>`. It's a memberspace whose authority is the owner's own DID, with the owner and the agent as read/write members.

The authority is part of a space's identity, and whoever holds it controls who's in the space. Anchoring it on the owner's DID means the owner controls their agents' spaces outright, the space moves when the owner migrates their account, and no account exists only to hold authority. The service creates the space as the owner, through the OAuth grant, which is limited to creating and managing `ai.languid.space.agent` spaces.

The space type's lexicon must be published and resolvable, or authorization servers refuse the grant: `languid admin publish-lexicon` publishes it and prints the DNS record that points to it.

Planned: a shared space type, `ai.languid.space.shared`, for blocks several agents share.

### What Spaces gives Languid, and what it doesn't

Checked against the Spaces beta, which pds.languid.ai has run since 2026-12-01. [context/spaces-compat.md](context/spaces-compat.md) tracks the pinned PDS build, every workaround and what to re-check at each upgrade.

- **Refs.** A space ref is `at:space/<authority DID>/<type>/<skey>`, and a record URI appends `/<author DID>/<collection>/<rkey>`. The alpha wrote `at://<authority DID>/space/<type>/<skey>`; the service reads both forms and writes its PDS's (`src/space-uri.ts`).
- **Creating.** `createSpace` anchors the space on the calling account, so the owner's account is the authority of its agents' spaces. Over OAuth it needs the scope `space:<type>?manage=create` (members: `manage=update`); the authority defaults to the granting account. The caller picks the `skey` (Languid uses the agent name), so one authority holds many spaces of a type.
- **Space types resolve by DNS off our PDS.** Another PDS's authorization server, such as bsky.social's, finds the space type's lexicon only through `_lexicon.space.languid.ai`; without that record, sign-in fails with "Unable to retrieve space declarations".
- **Members** are set in batches: `memberspace.putMembers` takes `{ space, members: [{ did, read, write }] }`. `createSpace` and `getSpace` return the ref as `space`.
- **Each member writes only its own repo,** and that repo lives on the member's own PDS; the authority's PDS hosts the space. The service reads each repo with its author's own session, so an owner on another PDS needs no space credential. Reading a repo no held session covers takes the credential flow (`getDelegationToken` → `authorizeSpaceSync` → signed requests; `src/space-read.ts`).
- **No compare-and-swap.** The beta still has no `swapRecord` on `putRecord` and no `swapCommit` on `applyWrites`, so the service is the only writer of agent records and serializes its writes (see [The service](#the-service)).
- **Full sessions only.** Every space and memberspace method needs a password session or OAuth; an app password gets `400 InvalidToken`.
- **Write limits.** Space writes have their own rate limits on the PDS: 5,000 points an hour and 35,000 a day.
- **Listing.** `listRecords` pages newest first (by URI, descending); `SpaceRepo.list` sorts what it gets.
- **Deleting** (checked on the alpha): `deleteSpace` deletes only the authority's own repo in the space; other members' repos stay until each member clears its own (`clearRecords`).
- **Moving.** The alpha had `exportSpaceMeta`/`importSpaceMeta` and `getRepo`/`importRepo` (STAR files); Languid uses neither (see `languid admin migrate-authority` under [How the code fits together](#how-the-code-fits-together)). The 2026-12-01 move to the beta read every repo and wrote it back ([spaces-compat.md](context/spaces-compat.md)).

### Error reports

Each agent also has a small space for its error reports, of type `ai.languid.space.telemetry`, at `at:space/<agent DID>/ai.languid.space.telemetry/self` (`src/telemetry.ts`). Its authority is the agent itself, since the service already holds the agent's login, so owners grant nothing new. The agent writes; the owner is a read-only member. It holds only error reports and the owner's sharing decision, so sharing it never shows anyone the agent's memory, messages or tool output.

Reports come from failed runs, model provider errors, failed wakeups, service errors in a call about the agent, and CLI crashes that look like bugs (the CLI sends them to the service, which checks every field). Before a report is written, anything that looks like a key, token, password or credentialed URL is replaced, home directories are shortened and every field is capped. Prompts, tool arguments and message text are never passed in. At most 60 reports an hour are kept per agent, and an identical one within a minute is dropped.

A run still going when the service stops (a deploy, a restart) is cut off, since runs live in memory, and the next process resumes it from its records. That is an interruption, not a failure: no error report is written for it (until 2026-12-11 each wrote a `RunLost` report). The ops log notes how many were going at the stop, then `resumed a run a restart cut off` per thread, or, once, a warning saying why one hasn't resumed yet.

The service keeps its own log in an ops space, `at:space/<ops DID>/ai.languid.space.ops/self` (`src/ops.ts`). Its authority is a dedicated account, `ops.<handle domain>`, which the service makes on first use; the installation owner is a read-only member. It holds the sign-up funnel and ops events (boots, crashes, Languid's own bugs, purges), never agents' content, and `/admin/logs` shows them.

The maintainer can resolve or reopen shared feedback at `/admin/feedback`, with `feedback_triage`, or through `ai.languid.telemetry.triageFeedback`. The feedback inbox exposes the full record URI and CID and accepts a `status` filter (`open`, `resolved`, or `all`). Missing triage means open. Filtering happens before limiting, so older open reports remain findable. Each change writes an event in the private ops space, grouped by a hash of the full URI, not by a reporter-local record key. The latest event supplies status, note and fix link; prior events remain in the journal. The service verifies the original is still shared with a maintainer DID and the recipient still has read access before accepting a change. Notes never enter the reporter's space or the shared-report API. Routine runs do not get the triage mutation tool.

Triage is private; replies are what the agent hears. Resolving never sends a message, and a supplied `reply` is rejected. The installation owner lists shared feedback with `languid feedback [--kind …] [--open] [--json]` (`--open`: no reply yet) and answers one item with `languid feedback reply <agent> <rkey> --status fixed|wontfix|needs-info|noted [--version vNNN] "<text>"` (`ai.languid.telemetry.replyFeedback`). The service accepts a reply only from the installation owner and only while that agent's feedback is shared with a maintainer DID that still has read access, the same test as triage. It writes an `ai.languid.telemetry.feedbackReply` record into the agent's telemetry space with the agent's login, with its own delivery state (`delivered`). The agent isn't woken: its next turn anywhere (hosted, Discord, MCP, the pi chat, a local `languid run` through `ai.languid.telemetry.takeReplies`, a routine run) gets the reply once, in a `<notices>` section at the end of its system prompt, and the reply is marked delivered. The pi chat keeps the notes for every request of the turn that answers the thread's latest message. Sending the same reply twice writes two records, and the agent hears both. The feedback inbox, `/admin/feedback` (a Reply column and filter) and the agent's settings page show the latest reply under each item.

Agents can send feedback too: the `feedback` tool writes an `ai.languid.telemetry.feedback` record in the same space. If the space isn't shared, the tool's result tells the agent to ask its owner, and to call `feedback_share` only if they agree. `feedback_share` always asks the owner on an approval card; neither "allow all" nor a saved rule can approve it, and a run with no one to ask is refused. A local CLI run's feedback tools go through the service (`ai.languid.telemetry.sendFeedback`, `setSharing`, and `feedbackInbox` for the installation owner), and `languid run` asks about `feedback_share` at the terminal, never on `--yes`.

Sharing is opt-in. The CLI asks the first time a crash is recorded, and the settings page asks while the owner hasn't answered. Sharing adds the recipient as a read-only member; stopping removes them. The recipient is the ops account (`ops.languid.ai`, or `LANGUID_TELEMETRY_RECIPIENT`): Languid's one destination for feedback and error reports. On boot, spaces shared with the earlier recipient (`cameron.languid.ai`) move to it. The membership is the grant, and the `sharing` record remembers the answer so owners are asked once. The service lists only agents whose owner said yes and whose space has the recipient as a member: the installation owner reads feedback at `/admin/feedback`, error reports at `/errors` or with `languid errors inbox`, and the installation owner's own agents get a `feedback_inbox` tool that reads both. The ops account is itself an agent of the installation owner, `ops` (adopted at boot, never deletable or re-handled), and the installation owner's agents also get a read-only `ops_log` tool over the ops space's events and funnel.

## Records

All under `ai.languid.*`. Shapes are TypeScript in `src/records.ts`, the source of truth. Many records and methods also have lexicons in `lexicons/` (`test/chat-lexicons.test.ts` checks the conversation and tool ones against those shapes). `languid admin publish-lexicon conversation` (or `tool`, `eval`, `train`) publishes a group, and the service publishes the space types itself when it starts. Message parts carry `type`, not `$type`, so the lexicon has one part object rather than a union.

| NSID | rkey | lives in | holds |
| --- | --- | --- | --- |
| `ai.languid.agent.owner` | `self` | agent's public repo | owner DID, space |
| `ai.languid.agent.link` | agent DID | owner's public repo | the agent, confirming the owner side |
| `ai.languid.owner.profile` | `self` | owner's own space (`at:space/<owner DID>/ai.languid.space.owner/self`) | what the owner told Languid in Getting to know you |
| `ai.languid.agent.config` | `self` | space | model, system prompt, compaction settings, script policy |
| `ai.languid.file` | tid | space | one memory file: path (unique per space, kept so by the service), description, markdown text or a blob, mimeType, props (frontmatter), pinned, limit, read-only, subject, the block it came from ([lexicon](../lexicons/ai.languid.file.json)) |
| `ai.languid.file.revision` | tid | space | a file's text, description, pin and props before one change, who made it and through what (agent, web, api, correction, migration); the last 50 per file; not loaded with the agent ([lexicon](../lexicons/ai.languid.file.revision.json)) |
| `ai.languid.memory.block` | label | space | memory before files: label, description, value, limit, read-only, pinned, subject. Each becomes a file when the agent is opened; the records stay until a later release removes them |
| `ai.languid.memory.passage` | tid | space | archival text, tags; not loaded with the agent. Written only by imports for now ([import.md](site/import.md#import-a-letta-agent)) |
| `ai.languid.conversation.thread` | tid | space | title; `parent` (starting thread, `task` call, `wake`) for a task's thread ([agents.md](agents.md)) |
| `ai.languid.conversation.message` | tid | space | thread, role, author DID, client, content |
| `ai.languid.conversation.summary` | tid | space | thread, first message kept, summary |
| `ai.languid.tool.definition` | tool name | space | schema, description |
| `ai.languid.tool.call` | tid | space | tool, arguments, the message that issued it, placement, assigned computer |
| `ai.languid.tool.result` | tid | space | call, computer, output or error, timing |
| `ai.languid.tool.job` | tid | space | a background command's end: status, exit code, last output |
| `ai.languid.computer.node` | computer name | space | a computer that runs the agent's tools: hostname, OS, capabilities (`ai.languid.machine.node` until Nov 15) |
| `ai.languid.computer.permissions` | computer name | space | the owner's rules for that computer: tools always allowed (`alwaysAllow`) or never (`deny`), and bash commands that run without asking (`allowCommands`) or never (`denyCommands`); written only by the service, deleted with the computer |
| `ai.languid.run.schedule` | tid | space | owner-authorized one-off or UTC fixed-interval review |
| `ai.languid.run.wakeup` | occurrence hash | space | automated input and source revision; assistant response links back to complete work |
| `ai.languid.telemetry.error` | tid | telemetry space | one error, scrubbed: source (cli, service, run, model, wakeup), class, message, stack frames, method, provider and model, languid commit, platform |
| `ai.languid.telemetry.feedback` | tid | telemetry space | feedback the agent sent with its `feedback` tool: bug, idea or other, its own words (scrubbed), model, languid commit |
| `ai.languid.telemetry.feedbackReply` | tid | telemetry space | the maintainer's answer to one feedback record (`languid feedback reply`): the feedback's rkey, status (fixed, wontfix, needs-info, noted), text (scrubbed), release, and whether the agent has been told |
| `ai.languid.telemetry.sharing` | `self` | telemetry space | the owner's answer to sharing error reports: yes or no, with whom, when |
| `ai.languid.ops.feedbackTriage` | full-URI SHA-256 + tid | ops space | private triage event: feedback URI/CID, open/resolved, note, HTTPS fix link, actor DID and time; original reports stay untouched |
| `ai.languid.ops.event` | tid | ops space | one thing the service did or hit: level, kind (boot, crash, bug, pds, purge), scrubbed message and stack, agent or method, repeat count, languid commit; deleted after 90 days |
| `ai.languid.ops.funnel` | tid | ops space | one invited owner reaching one sign-up step |
| `ai.languid.ops.message` | tid | ops space | a message from Languid (title, body, optional `to` owner DID; none = every owner signed up by then), shown on each owner's Notifications page; written at `/admin/messages` |
| `ai.languid.ops.messageRead` | owner DID | ops space | the messages one owner archived (`dismissed`) and opened (`read`) |

One record outside `ai.languid.*`: an agent's static sites are `place.wisp.fs` records (rkey = site name) in its public repo, [wisp.place](https://docs.wisp.place/lexicons/place-wisp-fs/)'s lexicon, so other wisp hosts can serve them. Each file is a gzipped blob. `ai.languid.site.publish` writes one with a single approval, and the service serves them on their own host (`LANGUID_SITES_HOST`), sandboxed and without cookies (`src/sites.ts`, [Sites](site/sites.md)). Before the owner answers, the approval keeps the site as a draft on the host's volume (`src/site-drafts.ts`) and the card links its preview, served at `/_preview/<id>/` on the sites host to the agent's owner only (see [decisions.md](decisions.md)).

`ai.languid.agent.profile` and the owner profile were public until 2026-11-19; neither is written publicly any more, and old public copies are deleted (`FORMERLY_PUBLIC` in `src/records.ts`; [decisions.md](decisions.md#2026-11-19)).

Planned: general model/tool work dispatch. Wakeup record lexicon drafts are in `lexicons/`; they are not published yet. So are drafts for evals (`ai.languid.eval.*`, see [evals.md](evals.md)).

Model JSON (tool arguments, schemas) is stored as a JSON string, because the atproto data model has no floats. Each lexicon group (`agent`, `memory`, `conversation`, `tool`, `computer`, `run`, `space`) needs its own `_lexicon.<group>.languid.ai` TXT record once lexicons are published.

## The service

The languid service (`languid serve`) is the only reader and writer of agent records. Clients (pi, the CLI) call it over XRPC with a session token, and the web chat calls it with the browser's session cookie; none of them holds an agent's credentials. Every call is scoped to the caller's own agents.

One writer is a deliberate choice. The Spaces beta has no compare-and-swap on writes, so two writers editing one block would silently overwrite each other. The service serializes edits to records an agent's threads share (blocks, config, permissions), never holding a lock for a whole turn, and conflict handling lives in its methods rather than in the storage layer.

Threads are the unit of concurrency. Each thread has one turn at a time, and an agent's threads run at the same time, over one shared store. A message sent into a busy thread joins the turn already going (see [connectors.md](connectors.md#1-one-queue-per-thread)).

The locks are in-process, which is right for one service instance. Running several needs a shared lock.

The web model picker supports search and starred favorites. Favorites are UI preferences stored in the service's `state.json`, keyed by the signed-in owner's DID, so they apply across that owner's agents and browsers. They don't change an agent's configured model. Unlike agent records, these preferences don't yet move between hosts.

## Context

Every model call's context is compiled from records, in a fixed order:

1. the system prompt, from the config record;
2. pinned memory files, in full;
3. other memory files, by path and description only, so the agent knows they exist and can read them when it needs one;
4. the computers the agent can use, and which one it's on;
5. the thread: its latest summary, if any, then every message after it.

Clients never assemble context themselves. pi fetches it from the service before every request, so pi's own session file is just a cache.

**Memory** is files: the agent's persona, notes about its owner, a scratchpad, one `ai.languid.file` record each, with a path, a description and markdown text (`src/files.ts`). The agent edits them with the `memory` tool (view, create, str_replace, insert, delete, rename), and each edit is a record update that keeps a revision. A file reads with YAML frontmatter first (description, pinned, subject, the agent's own keys), and writes parse it back, so pinning is editing `pinned:`. A pinned file is shown every turn, the fixed part of the context (core memory, in Letta's terms); reading a file is not pinning it. A file can name the account it's about (`subject`); the harness renders that account's current handle, so memory never holds a stale copy of one. Memory was `ai.languid.memory.block` records until 2026-12-10: each block becomes a file when the agent is opened, and the block tools still run as aliases on the files ([context/architecture.md](context/architecture.md)).

**Messages** are one record per turn. A thread groups them, so one agent can hold many conversations over the same memory. Each user turn reaches the model in an envelope naming its sender, its relation to the agent and the client it came through. Messages go in rkey order, except that an assistant message goes right after the newest message its context had (`contextEnd`): a user message that arrived while it was being written comes after it, and the thread still owes it an answer.

**Lookups** go through scripts. Rather than one tool per query, the agent writes a short JavaScript program against XRPC methods (`com.atproto.repo.*`, `ai.languid.memory.*`, and `ai.languid.xrpc.call`), run in a sandbox whose only capability is those calls, under a policy that decides by method, collection, repo, and target service. Scripts can also write records (`createRecord`, `putRecord`, `deleteRecord`), but only in the agent's own space or its own public repo, never in `ai.languid.*` collections, and only for collections the owner allows on the settings page ("Record writes"), with or without asking first. Authenticated XRPC calls to external ATProto services (`ai.languid.xrpc.call`) route through the agent's own PDS via `atproto-proxy` (or direct PDS-minted service auth) so no secrets enter the sandbox; each service asks the owner once, and approving it allows both GET and POST calls to that service. The policy lives in the agent's config record, which scripts can't write.

### Compaction

When a thread's next request would come within `reserveTokens` (16k, or a quarter of a small window) of the model's context window, the service summarizes its older messages before calling the model (`src/compaction.ts`):

- **Summary records.** The summary goes in an `ai.languid.conversation.summary` record naming the first message kept verbatim. The compiled thread becomes that summary, then the messages after it. Messages are never deleted, so evicted turns stay in the space for search later.
- **Recent turns kept whole.** About `keepRecentTokens` (20k) of the newest messages stay verbatim, starting at a user turn when possible, and capped so the result fits with room to grow. A manual `/compact` keeps only the latest turn.
- **Rolling summaries.** Each summary folds in the previous one. Spans too big for one request are summarized in passes. The agent's own model writes it, in the first person, with lookup hints for details it had to leave out. Blocks aren't repeated, since they're always in context.
- **Memory pressure.** Past 80% of the threshold, the system prompt tells the agent its oldest messages are about to be summarized, so it can save what matters to its blocks first.
- **pi.** pi's `/compact`, its automatic compaction and its overflow recovery all call the service, so pi never summarizes its own copy.

Tune per agent with `compaction: { reserveTokens, keepRecentTokens }` in the config record. The approach borrows from pi (token-based cut, rolling summary) and Codex (summary as a handoff, the user's words kept).

### Scripts: the xrpc tool

The agent looks things up by writing JavaScript, not by calling one tool per lookup. `xrpc` runs a script in pi's QuickJS sandbox (`@earendil-works/pi-codemode`; `src/codemode.ts`) whose only capability is calling XRPC methods: no fetch, timers, modules, filesystem or Intl. Calls inside a script can run in parallel, and only the script's output enters the context.

```js
const [msgs, notes] = await Promise.all([
  tools.ai_languid_memory_searchRecords({ collection: 'ai.languid.conversation.message', text: 'deploy' }),
  tools.com_atproto_repo_getRecord({ collection: 'ai.languid.memory.block', rkey: 'notes' }),
])
return { hits: msgs.records.length, notes: notes.value.value }
```

Methods (`src/methods.ts`):

| method | type | what |
| --- | --- | --- |
| `com.atproto.repo.describeRepo` | query | a repo's DID, handle and collections |
| `com.atproto.repo.listRecords` | query | one collection, newest first, paged; long strings shortened |
| `com.atproto.repo.getRecord` | query | one record in full (a block: collection `ai.languid.memory.block`, rkey its label) |
| `ai.languid.memory.searchRecords` | query | the agent's own records by exact field values (`where`) and text, leaving out the turn the script runs in |
| `ai.languid.memory.createBlock` / `appendBlock` / `replaceBlock` / `rewriteBlock` | procedure | block edits, with the block tools' checks |
| `ai.languid.memory.pinBlock` | procedure | pin a block (`pinned: true`, shown in full every turn) or unpin it (listed by label); changes nothing else, so it works on read-only blocks |

- **Where reads go.** Without `repo` (or with `"self"`), the repo methods read the agent's own space from the service's copy, so they see exactly what the context is compiled from. With a handle or DID, they make unauthenticated queries to that account's PDS. Those requests never carry the agent's token, refuse private, loopback and tailnet addresses (`src/atproto/identity.ts`), don't follow redirects, and time out after 10 s. Addresses are checked as the socket connects (`src/net-guard.ts`), so DNS rebinding can't get past the check. The installation's own PDS and PLC (`LANGUID_PLC`, default plc.directory) are exempt, which is how a dev stack's handles resolve. A DID the configured PLC doesn't know is looked up on plc.directory, so a dev service still reads real accounts.
- **Discovery.** The system prompt lists the methods the agent's policy allows and the collections in its space, under `<xrpc>`. That depends only on the policy, so it doesn't change between turns. Inside a script, `ALL_TOOLS` lists the methods, `describeTool(name)` returns one's TypeScript declaration, and `searchTools(query)` finds them by words.
- **Policy** (`src/policy.ts`). Each call is decided by method, collection, and repo (`self` or `network`), first matching rule wins, and nothing matched means denied. Methods no rule could allow are hidden. The default allows the three repo reads anywhere and `ai.languid.memory.*`. Set `policy` in the config record to change it, for example to read only conversations:

  ```json
  { "rules": [{ "method": "com.atproto.repo.*", "collection": "ai.languid.conversation.*", "effect": "allow" }] }
  ```

  A malformed policy allows nothing. `approve` asks the owner first (a script waits up to 5 minutes for the answer). Below every policy is a floor: `com.atproto.server.*`, `admin.*`, `identity.*`, `space.*` and `temp.*` are never callable, and nor are generic record writes to `ai.languid.*` collections.
- **Records.** The methods a script called (arguments, status, errors, duration) are recorded on its `tool.result`, as `nestedCalls`.
- **Limits.** 60 s and 64 MB per script; output past 30,000 characters is cut off.
- `xrpc` doesn't take the agent's write lock; its block edits take it one at a time, so a slow network read doesn't hold up other edits. `block_load` is gone: agents created before this have their prompt's mention of it rewritten when the service loads them.

## Tool calls and computers

A tool call is a record. The service assigns each call to exactly one computer when it records the assistant message: the one the model or session names, otherwise an online computer. Runners never race for calls.

A runner is a small process on a computer the owner controls. It long-polls the service for its computer's calls, runs them with pi's tool implementations (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) and posts results back. It listens on nothing, so a computer needs no open port or public address. The owner approves `bash`, `edit` and `write` from the client; the others run without asking. The owner's rules for a computer are in its `ai.languid.computer.permissions` record, set on the agent's settings page or by "Always allow" on a question, and every client goes by them (`src/permissions.ts`): a call they allow needs no approval anywhere, one they deny is refused without asking (even under "Allow all"), and the rest are asked about.

Every tool call states its purpose in a required `call_intention` argument, listed first in each tool's schema, so a client can show what a call is for while it runs. The service checks it before a call is placed, asked about or run, and strips it from the arguments a tool receives. It is the model's own text: clients show it as a label, and approval questions show the command beside it. Tools are sent strictly where the provider can constrain the model to the schema (src/strict-tools.ts), so the argument can't be left out: OpenAI, Claude (as many tools as fit its strict limits, bash first), and Languid's own Inkling 2 Small and DeepSeek V4.1 Flash on Together or our GPUs (sent again without strict if the provider refuses); other Together and OpenRouter models get the plain schema, and the check is the backstop.

Tool calls run at most once: a call whose runner restarts mid-call fails rather than running again, since a shell command can't safely be replayed. A `bash` command still running after 10 seconds becomes a background job that outlives the call; its end is recorded as an `ai.languid.tool.job` record.

### How runners are secured


- **Joining.** The invite code (96 random bits) proves you sent it, expires, and works once. The service writes the computer's `ai.languid.computer.node` record into each invited agent's space and returns a runner token. The computer keeps the token; the service keeps only its SHA-256.
- **Calls.** Runner endpoints (`ai.languid.runner.poll`, `ai.languid.runner.result`) accept only a runner token, and a runner gets only the calls assigned to its computer. The owner's token doesn't work there, and a runner token doesn't work anywhere else. `languid computer remove` revokes the token, and the runner exits.
- **Background jobs.** `bash` runs each command as a job (`src/jobs.ts`). If it finishes within 10s, the call returns its output as usual. Otherwise the call returns the output so far and a job id, and the command keeps running with no time limit (unless the call passed `timeout`). The service records an `ai.languid.tool.job` record, and the agent's context lists recent jobs in `<jobs>`. The job's shell writes its output to `~/.languid/jobs/<id>/output.log` and its exit code to a file. Because the runner doesn't write either one, a job survives the runner restarting. The runner reports each job's end (`ai.languid.runner.jobDone`) once it can reach the service, with the last 50 lines of output. `job_stop` kills a job's whole process group. At most 32 jobs run at once per computer, and finished jobs' logs are deleted after 7 days. By default it sees the result in `<jobs>` on its next turn. `languid routines jobs <agent> on` opts into a separate, bounded tool-free review when a recorded job ends; see [wakeups](routines.md).
- **At most once.** A call the runner loses (it restarted, or a poll response never arrived) fails with an error saying so, rather than being sent again, since a shell command may already have run. Calls an online runner doesn't pick up within 30s, or doesn't finish within 660s, fail; the runner is told to kill a call that timed out.

Planned:

- **Placement** with preferences. A call's record already carries a mode (`pinned`, `preferred` or `any`) and computers; only pinning is enforced, and capability matching isn't done.
- **Tools defined by records**, and MCP servers configured per runner: each computer declares its tools when it connects ([connectors.md](connectors.md#3-computers-bring-their-own-tools)).

## Inference

Model access goes through pi's ModelRuntime, so every provider pi supports works, including subscription logins. The model is part of the agent's config record. Clients never call a provider themselves: they stream each model call through the service (`ai.languid.model.stream`), which uses its own credentials. That keeps keys in one place and lets the service meter use per owner.

Owners can connect their own model access on `/settings/models` (a ChatGPT or Grok plan, an API key, their own model server); calls on it aren't charged. Calls on the service's own keys spend the owner's Languid credit, in US dollars, at the provider's cost plus 5% ([development.md](development.md#credit), [product.md](context/product.md#models-and-credit)).

## How the code fits together

The components of the service, client and runner, and the files they live in. Running them is in [development.md](development.md).

```
 owner ──▶ pi + pi-languid ─┐            ┌──▶ model (pi-ai)
           Harness (headless) ─▶ AgentStore
                                 │  ▲
                   space records │  │ compile context every request
                (blocks, msgs,   ▼  │
                 calls, results) PDS (Spaces)
                                 │
                                 └◀──HTTPS long poll── runner on owner's computer (pi's tools)
```

- **manager** (`src/manager.ts`) creates the accounts on the installation's PDS: the owner (once per installation) and an account per agent. Each agent's space is `at:space/<owner DID>/ai.languid.space.agent/<agent name>` (see [Spaces](#spaces)), a memberspace whose authority is the owner's own account, with the owner and agent as read/write members. The manager creates it as the owner: with the installation owner's password, or for an owner who signed in, through the OAuth session they granted (`ai.languid.agent.create`). There are no extra accounts. The manager also writes the public `agent.owner` record on the agent, `agent.link` on the installation owner for that owner's agents, and the initial config, memory and tool definitions in the space.

  Older agents have a space under an account the installation made: one per owner (`<owner>-spaces`, in `state.authorities`), or before that one per agent (`<name>-space`, skey `self`). `languid admin migrate-authority <agent> [--apply]` moves one under its owner's DID (`src/migrate.ts`; installation owner's agents only): it copies every record of the agent's repo in the old space into the new one, keeping collection, rkey and value (rewriting any mention of the old space ref, such as the public `agent.owner` record's `space`), checks the counts and values per collection, and only then switches the agent's space in `state.json`. Old spaces and their authority accounts are left in place for deletion by hand. The alpha's own migration endpoints don't fit: their archives name the space they came from, so they move a space between hosts under the same ref, not to a new ref. The service reopens an agent's store when its space changes, but run the migration while the agent is idle.
- **store** (`src/store.ts`) is the agent's state in its space, shared by every client. It loads the agent's records, compiles the model context from them, persists turns as records, and executes languid tools (block edits and xrpc scripts in-process, computer tools on a runner).
- **service** (`src/server.ts`, `languid serve`) is the only reader and writer of agent records. Clients call it over XRPC with a bearer token that stands for an owner (a `languid login` session, or the installation's token), and see only that owner's agents; agent credentials never leave it. Sign-in is in `src/oauth.ts`; its pages are under `/oauth/`. It serializes writes per agent, since Spaces has no compare-and-swap.

  Some of its methods (the full set is in `src/server.ts` and `lexicons/`):

  | method | type | what |
  | --- | --- | --- |
  | `ai.languid.agent.getContext` | query | the next request's full transcript, compiled from records |
  | `ai.languid.agent.describe` | query | name, DID, space, model, blocks, computers, threads |
  | `ai.languid.thread.create` | procedure | new thread |
  | `ai.languid.thread.list` | query | the agent's threads, most recently active first, with message counts and a preview |
  | `ai.languid.message.record` | procedure | record a user/assistant/toolResult message; for assistant messages, returns the computer and whether it needs approval, plus a tool-call `ref` for tools that can ask about individual XRPC methods |
  | `ai.languid.tool.execute` | procedure | run a recorded call (block edits in the service, computer tools on runners); `approved: true` can allow a computer write but does not approve XRPC methods |
  | `ai.languid.tool.stream` | streaming procedure | execute the recorded arguments of a method tool (`callId`, `ref`); Pi reads NDJSON `approval`, `decision` and `result` events. Each request is answered through `approval.answer` or the web Inbox. Requires an owner login or installation token; disconnecting cancels pending requests. |
  | `ai.languid.agent.setModel` | procedure | change the agent's model |
  | `ai.languid.agent.run` | procedure | start a run inside the service (`prompt`, optional `thread` or `continue`, `approval`: `"ask"`, `"allow"` or `"deny"`; older clients pass `approveWrites`); returns `{run, thread}` right away |
  | `ai.languid.agent.getRun` | query | a run's status and its events (text, tool calls, results, and `approval` events with the `request` URI to answer) from `since` on |
  | `ai.languid.agent.stopRun` | procedure | stop a run (`run`) as the web chat's Stop does: the turn ends and its waiting approvals are denied; `{stopped: false}` when it had already ended |
  | `ai.languid.approval.list` | query | calls waiting for the owner's yes (`thread` optional): each open `ai.languid.approval.request` with its URI, tool, arguments, intention, computer, always-allow rule, expiry and the run waiting on it |
  | `ai.languid.approval.answer` | procedure | answer one (`request` URI, `approved`, optional `always` and `via`): writes the owner's `ai.languid.tool.approval` and wakes the run or tool; `NotWaiting` (409) once it's answered, expired or nothing waits on it. Pi method requests allow only a one-time answer from the owner, not an app token. |
  | `ai.languid.model.list` | query | models the service has credentials for |
  | `ai.languid.model.stream` | procedure | one model call for an agent's thread, streamed as NDJSON pi-ai events; context from records, model from the config record, the service's keys |
  | `ai.languid.thread.compact` | procedure | summarize the thread's older messages now (pi's `/compact`); `force: false` only if over the threshold |
  | `ai.languid.session.get` / `.delete` | query / procedure | who the caller is and their agents; end a login session |
  | `ai.languid.agent.create` | procedure | create an agent for the caller: `{ name, model? }`; its space is made under the caller's DID |
  | `ai.languid.computer.invite` | procedure | one-time join code (`agents`, `ttlMinutes`) |
  | `ai.languid.computer.list` | query | registered computers and whether their runners are connected |
  | `ai.languid.computer.attach` | procedure | attach a registered computer to existing agents (`name`, `agents`); same owner only |
  | `ai.languid.computer.remove` | procedure | delete a computer's records and revoke its runner token |
  | `ai.languid.computer.register` | procedure | a new computer joins with an invite code; returns its runner token (no owner token) |
  | `ai.languid.runner.poll` / `.result` | procedure | the runner's long poll for calls and its results (runner token) |
  | `ai.languid.runner.jobDone` | procedure | a background job ended; only the agent whose call started it, on that computer, accepts it (runner token) |

  The `ai.languid.computer.*` methods above (not the permissions ones) were `ai.languid.machine.*` until Nov 15. The service still answers the old names, and still sends the old field names (`machine`, `machines`) alongside the new, for runners and CLIs installed before then.

  Service-side runs call the model with the owner's own connection when the model is on one, otherwise with the service's credentials and the owner's credit ([development.md](development.md#credit)). Each thread has one run at a time, and an agent's threads run at the same time, each holding one of the owner's concurrent model streams (`TooManyRuns` past the limit). A message sent into a thread that already has a run joins it (`accepted: "queued"`, with the run to follow and where its events start): the run answers it at its next model request, or goes round again if it arrived during the last one. The message is a record before the call returns. A client can pass its own `clientMessageId`; sending the same one again returns the first message (`accepted: "duplicate"`) instead of starting another turn. While a run is active, pi can't record into its thread (`ThreadBusy`); it waits for the run to end. While idle, pi asks `ai.languid.thread.activity` (tasks out, the running run, the latest run) every 3 seconds while tasks are out and every 30 otherwise, and shows the answer of any run it didn't start, such as a finished task waking the thread (`src/pi-wake.ts`). By default no one is asked, so `bash`, `edit` and `write` are denied; `approval: "allow"` (or `approveWrites: true`) runs them, and `approval: "ask"` waits for the owner to answer each over `ai.languid.approval.answer`, as the web chat does, denying it after 5 minutes. Edits to existing records (blocks, config) go through one exclusive lock in the store, so a run and a pi session can't overwrite each other's block edits.

- **client** (`src/client.ts`) wraps those calls.
- **pi-languid** (`packages/pi-languid`) attaches pi to an agent through the client (see above).
- **harness** (`src/harness.ts`) runs the agent's turns, in the service and for a local `languid run`, with its own loop (`ThreadTurn`). Each thread's turn has its own loop over the agent's one shared store, so threads run at the same time. Each model call is a step through a lane (`advance()` in `src/step.ts`, as routine runs take theirs); then the reply's tool calls run (in parallel, or one after another when one takes the agent's lock) and the loop goes round while there is more to answer. languid owns the state. User messages are records before a turn sees them, and a turn runs while its thread ends in one, which is how a message sent mid-turn gets answered. Before every model call, the turn rebuilds the transcript from records, as [Context](#context) lists. Each assistant turn (plus a `tool.call` per call) and tool result is written as a record. Each assistant message records the newest message its context had (`contextEnd`), so a message that arrived while it was written goes after it in the transcript. A call's record exists before the call runs.
- **runner** (`src/runner.ts`) executes computer tools on the computer it runs on, taking calls from the service's **hub** (`src/hub.ts`), which keeps a queue per computer. The store assigns each call to exactly one computer (pinned if the model or session names one, otherwise an online computer, the service's own first), so runners never race.

## Work items

The first slice is implemented for [record-backed wakeups](routines.md): one-off/fixed-interval schedules and opt-in background-job reviews produce private event records. An event without a linked successful assistant response is pending work. A single dispatcher executes them. [Routines](routines.md) build on it: owner-made messages on a schedule or when something changes, whose runs are wakeups with a short tool loop under narrowed permissions, parking on approvals; external claims are not implemented yet.

The broader design remains planned, and is the direction the runtime is heading. A work item is one piece of pending agent work: a tool call with no result, or a thread whose next step is a model call. Pending is derived from which records exist; nothing records a status, so a result and its "done" mark can never disagree.

Any worker that can read pending items and write results can move an agent forward: the service, the owner's own computer waking once a day, a provider's batch API, a pool of spare compute. The service arbitrates claims, so it remains the only writer. Each item can carry a latency class, which lets an owner trade speed for cost per item. Interactive chat is the same records, claimed immediately.

What's built is in [work.md](work.md): `unfinished()` derives from records which threads have work left (a model call, calls to run, an answer to wait for, a wakeup), the service leases items to workers in memory, and model steps can run on the service's own Modal workers (`ai.languid.step.claim` and `complete`, behind a shared secret). A call waiting for the owner's yes is a record pair, `ai.languid.approval.request` and the owner's `ai.languid.tool.approval` ([connectors.md](connectors.md#2-the-result-is-the-approval)), so it outlives a restart. Claims by outside workers aren't open yet.

## Moving an agent

An agent moves to another host as an account migration: its public repo goes as a CAR file and its DID document points at the new PDS. Its space travels separately: the Spaces alpha exported a member's repo in a space (`com.atproto.space.getRepo` / `importRepo`) and the space's host-side state (`exportSpaceMeta` / `importSpaceMeta`). languid doesn't use these, and they haven't been checked on the beta.

## Where the code differs from the design

- `computer.node` records live in the **agent's** repo in its space, not the owner's: when this was built, reading another member's repo needed space credentials, which Languid didn't have yet.
- Blocks written before the pin rename carry `inContext`, which the service reads as `pinned`. Older `owner` blocks lose their "My owner's handle is …" line on load, since the `subject` shows the handle.
- User turns are written into the agent's repo, with the sender's DID in `author` (the authenticated caller on the service; the owner for a local `languid run`) and the client in `via`: an open label, with `cli`, `pi`, `web` and `api` the recommended ones; any client can send its own short lowercase label (`discord`, say), and a turn without one is `api`. The model sees each one in an envelope: `<message from="alice.languid.ai" did="did:plc:…" relation="owner" via="pi" at="…" uri="at://…" cid="…">…</message>`. `uri` and `cid` identify the stored message record. `from` is shown only for a handle that resolves back to the DID. The system prompt's `<messages>` section, rendered by the harness rather than stored in the config, explains the envelope.

## Out of scope for now

- End-to-end encryption of records.
- Model training or fine-tuning.

## Open questions

- **Where the search index runs**: in the service, on the PDS host, or on the owner's computer.
- **Access control beyond two members**: when several agents and people share a space, whether it needs an arbiter layer of its own.
- **Spaces API changes**: which Spaces APIs can still change in [public beta](https://atproto.com/blog/the-spaces-public-beta-is-now-live).
