# Chat apps: the inbound path

One path for every chat app an agent talks in (`src/inbound/`). Discord and Telegram use it since 2026-12-04 (Cameron asked for a shared path after the integrations review, comparing Letta channels, Hermes Agent's gateway and OpenClaw). Colibri moves onto it next (below).

## The pipeline

Each app turns what it hears into an `InboundMessage` (app, agent, bot, place {dm|group|thread}, sender {id, name, handle, isBot, relation owner|paired|guest}, text, stable id, addressed mention|reply|name|other|none, images, time) and gives an `Outlet` (post, askOwner, typing, limits {maxLen, format, split}). `Inbound.receive(msg, ctx)` then:

1. **Dedupe** on the message id before anything happens (`Seen`, a day, bounded). The id is also the run's clientMessageId.
2. **Access** (`access.ts` `decide`): DM policy owner / pairing / anyone / off; place mode off / mentions / anytime; `guests` (Discord "Anyone in servers", Telegram "Anyone in groups"). A reply to the agent counts as a mention; a message for another bot is left to it; guests are never overheard. History is context only and never starts a turn.
3. **Loop guard**: bots are ignored unless the policy allows them; at most 4 bot-started turns per place until a person writes there (Hermes' max_hops).
4. **Guest limits** (`GuestLimits`, shared by all apps): per sender 5 turns / 10 min and 40 a day, $0.50 a day per sender and $3 a day for all guests of one agent (USD from the run's tally; `LANGUID_GUEST_*` env vars change them). They never touch the owner's `limit('model', owner)`, so a stranger can't lock the owner out. After a guest turn fails for want of credit, no guest or bot starts a turn with that agent until the owner writes.
5. **prepare**: the app's own side effects once a message is taken (Discord opens a thread for a mention).
6. **Render** (`render.ts`): one escaped `<channel_message app from relation at>` wrapper for anyone's message and for every earlier message shown as context. The owner's own message with no context stays plain (its envelope says it's theirs). Names are sanitised to one line.
7. **Route** (`route.ts`): one key per place; a guest's DM never shares the owner's thread.
8. **Start or join** the run, with the guest named on the message record (`guest`, relation "other" in the envelope).
9. **Follow** (`follow.ts`): approval questions to the owner's DM only, typing, one reminder when an addressed turn ends unanswered, a short notice on failure; a refused question doesn't stop following.

Replies go through the outbox (`outbox.ts`): split after formatting so no part is over the app's limit, plain text when the app refuses the formatting or length, and rate limits waited out.

Approval buttons carry a 16-character token (hash of agent and call id), not an in-memory key: after a deploy the host finds the waiting call among running runs (`findWaiting`), since a resumed run keeps its call ids. Only the app's approver presses them (Discord: the application owner, on that bot; Telegram: the linked account); "Always allow" only where the question offered it.

"to dm" from a server or group conversation goes back into that conversation only when the owner started the turn; a guest-started turn keeps "dm" a DM (`Inbound.ownerStarted`).

## Colibri: what's left to move (for the Colibri thread)

Colibri (src/colibri-listen.ts, the `wake` closure in server.ts) still has its own copies of these stages. To move it:

- Build an `InboundMessage` from a notification: app `colibri`, bot = agent name, place = `placeOf(n)` (kind `thread` when `n.thread`, else `group`), sender {id: author DID, handle, isBot: `author.isBot`, relation: owner when the author is the agent's owner, else guest}, addressed `mention` or `reply` from `n.kind`, id `colibri:<notification id>`.
- Policy: per-channel Off / Mentions / Anytime from the sealed Colibri settings is `place`; `guests: true` (any member may mention it); `bots: true`, so the shared loop guard (4 per place until a person writes) replaces the listener's own.
- Its caps (4 per author+channel per 10 min, 20 per author per hour, 200 per agent per day, `LANGUID_COLIBRI_DAILY_WAKES`) become `GuestLimits` options for the colibri app; keep the numbers.
- Its `<colibri_message>` wake text becomes `renderTurn` (`<channel_message app="colibri">`); keep the line on how to answer with colibri_send.
- `Outlet`: post = colibri_send's post with replyTo; askOwner = undefined (colibri_send no longer asks; other tools' approvals stay in the Inbox); no typing.
- Keep "seen only after the run starts": mark seen in `ctx.started`, not before receive, and `Seen.forget` the id when starting fails so catch-up retries.
- Delete the Colibri copies once it's on the path: its seen set, cap counters, loop guard and wake text.
- Known gap: Colibri writes through `ai.languid.xrpc.call` still follow policy rules, not the Colibri settings.
