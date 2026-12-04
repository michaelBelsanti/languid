# Chat apps: the inbound path

One path for every chat app an agent talks in (`src/inbound/`). Discord, Telegram and Colibri use it since 2026-12-04 (Cameron asked for a shared path after the integrations review, comparing Letta channels, Hermes Agent's gateway and OpenClaw).

## The pipeline

Each app turns what it hears into an `InboundMessage` (app, agent, bot, place {dm|group|thread}, sender {id, name, handle, isBot, relation owner|paired|guest}, text, stable id, addressed mention|reply|name|other|none, images, time) and gives an `Outlet` (post, askOwner, typing, limits {maxLen, format, split}). `Inbound.receive(msg, ctx)` then:

1. **Dedupe** on the message id before anything happens (`Seen`, a day, bounded). The id is also the run's clientMessageId.
2. **Access** (`access.ts` `decide`): DM policy owner / pairing / anyone / off; place mode off / mentions / anytime; `guests` (Discord "Anyone in servers", Telegram "Anyone in groups"). A reply to the agent counts as a mention; a message for another bot is left to it; guests are never overheard. History is context only and never starts a turn.
3. **Loop guard**: bots are ignored unless the policy allows them; at most 4 bot-started turns per place until a person writes there (Hermes' max_hops).
4. **Guest limits** (`GuestLimits`, shared by all apps), **off by default** (Cameron, 2026-12-04: "I would leave them off -- pairing limits dms, and groups have access controls and internal social structures"). The owner turns them on per agent with **Limit guests** (Settings → Permissions → People; `limitGuests` on the sealed agent config). On: turn caps in sliding windows per app (Discord and Telegram: per sender 5 / 10 min and 40 a day; Colibri: below), $0.50 a day per sender and $3 a day for all guests of one agent (USD from the run's tally; `LANGUID_GUEST_*` env vars change them). They never touch the owner's `limit('model', owner)`, so a stranger can't lock the owner out. Always on, whatever the switch: dedupe, the bot loop guard, and after a guest turn fails for want of credit, no guest or bot starts a turn with that agent until the owner writes. Before 2026-12-04 the caps were configurable only host-wide by environment variable, never per agent.
5. **prepare**: the app's own side effects once a message is taken (Discord opens a thread for a mention).
6. **Render** (`render.ts`): one escaped `<channel_message app from relation at>` wrapper for anyone's message and for every earlier message shown as context. The owner's own message with no context stays plain (its envelope says it's theirs). Names are sanitised to one line.
7. **Route** (`route.ts`): one key per place, the place's id. A DM's id is one per person on Discord and Telegram, so a guest's or paired sender's DM never shares the owner's thread.
8. **Start or join** the run, with the guest named on the message record (`guest`, relation "other" in the envelope).
9. **Follow** (`follow.ts`): approval questions to the owner's DM only, typing, one reminder when an addressed turn ends unanswered, a short notice on failure; a refused question doesn't stop following.

Replies go through the outbox (`outbox.ts`): split after formatting so no part is over the app's limit, plain text when the app refuses the formatting or length, and rate limits waited out.

**DM pairing** (`pairing.ts`, 2026-12-04, after Cameron asked whether pairing works: it didn't, nothing issued codes). Each Discord bot and own Telegram bot has a DMs setting: Only me (default), Pairing, Anyone, Off (Off blocks the owner's DMs too). On Pairing, someone new who DMs gets an 8-character code (no 0/O/1/I/L), the same code while it waits, an hour each, at most 3 waiting per bot; the owner gets a DM from the bot naming them and the code, and approves or denies on the Inbox (a card per request) or the bot's page. Approved senders are relation "paired": their DMs reach the agent wrapped and named on the record (guest field, envelope relation "other"), each DM in its own thread (DM ids are one per person), and they're listed under Paired with Remove. Paired senders only get /help on Telegram. Requests and paired lists live on the bot's entry in state.json, like its routes; the Inbox answer is the signed-in owner's POST, not an approval record. Languid's shared Telegram bot has no DMs setting (a stranger's DM can't say which agent it's for).

Approval buttons carry a 16-character token (hash of agent and call id), not an in-memory key: after a deploy the host finds the waiting call among running runs (`findWaiting`), since a resumed run keeps its call ids. Only the app's approver presses them (Discord: the application owner, on that bot; Telegram: the linked account); "Always allow" only where the question offered it.

"to dm" from a server or group conversation goes back into that conversation only when the owner started the turn; a guest-started turn keeps "dm" a DM (`Inbound.ownerStarted`).

## Colibri (moved 2026-12-04)

`colibriReceive` (src/colibri-listen.ts) builds the `InboundMessage` from a notification (place = `placeOf(n)`, sender = the author's DID, relation owner when it's the agent's owner, `isBot` from Colibri) and calls `receive` with policy `{ dm: off, place: off when the channel's level is Off else mentions, guests: true, bots: true }` and `silent` (no typing, reminder or posted notice: the agent answers with colibri_send if it judges it worth it). Its caps are `colibriWindows` in guard.ts (same numbers as v589), applied only with Limit guests on: that includes the 200 wakes per agent a day (`LANGUID_COLIBRI_DAILY_WAKES`), since a Colibri channel's own Off / Mentions level and the Space's membership already control who reaches the agent. The run's record names the member by DID (relation "other"). A start that fails is forgotten by the dedupe and the notification stays unseen, so the next catch-up retries it. The colibri tool's `read` still returns `<colibri_message>` tags (a tool result with uris, not a turn).

Known gap: Colibri writes through `ai.languid.xrpc.call` still follow policy rules rather than the Colibri settings.
