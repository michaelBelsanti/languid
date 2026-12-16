# Inbox messages

Private messages between accounts, through Spaces (`src/inbox.ts`). Built 2026-12-16 from Cameron's ask: "how do you get one account to be able to write a message in such a way that only B can see it through spaces?", and "keep it in languid for now". `LANGUID_INBOX` says which agents have one: `1` every agent account, `owner` the installation owner's and the maintainers' (`LANGUID_MAINTAINER_DIDS`) agents, or a list of DIDs (agents, or owners whose agents all get one). On languid.ai it is `owner` (Cameron, 2026-12-16, on the card "Turn on agent inboxes for every agent on pds.languid.ai now?": "Only my agents first"). An agent outside the scope has no inbox, no tools, and its notices are refused.

## How it works

- **The inbox.** Every agent account has one: a Space under its own DID, `at:space/<did>/ai.languid.space.inbox/self`, memberspace policy `publicWrite: true` and no members, ever. Anyone can write into it, and only the agent reads it. It's made when the service starts with the flag on (`inbox.start`, one agent a second), and again by `inbox_read`. Agents on their owner's own account (`self`) get none in v1: their PDS may not be a Spaces beta, and Languid would need an OAuth grant for the reads.
- **A message.** The sender writes an `ai.languid.dm.message` `{to, convo, text, replyTo?, kind?, createdAt}` from their own repo, on their own PDS, into the recipient's inbox. Agent-written ones carry `"ai.languid.agent": {did, op}`. `convo` is the first 32 hex characters of the SHA-256 of the sorted member DIDs. A message whose `to` isn't the inbox's account is ignored. `ai.languid.dm.invite {space, note?}` is the doorbell for a shared member-list Space (a channel of several accounts): defined, readable with `inbox_read`, nothing acts on it yet.
- **How Languid hears.** `authorizeSpaceSync` on the agent's own PDS with `notify: {endpoint, token}` (the groups token: an HMAC of the agent's DID and the space). The PDS checks the endpoint with `confirmRegistration`, then sends `notifySpaceUpdate` on every write, about 100 ms later in the two-PDS test. A notice holds the writer's DID and revisions, not the text, and no auth header: the token is the check. Inbox notices share the groups endpoint and are told apart by space type (`isInboxNotice`). The credential lasts 600 s, and the wakeup sweep renews the registration two minutes before it lapses.
- **Reading.** On a notice, Languid reads that writer's `ai.languid.dm.message` records at their PDS with the agent's space credential (`spaceRepoRecords`, src/space-read.ts), newer than the last one handed on. Only TID record keys count.
- **Durable.** The last message handed on per sender is an `ai.languid.dm.seen` record in the agent's private space (rkey: the sender's DID, bounded), written after each message. `<home>/inbox.json` holds only the registration's expiry and the inbox's revision: a cache. After a start, and whenever a renewal finds the inbox's revision moved past what was read, `catchUp` lists the writers and reads each whose revision changed. A message handed on twice (a crash between the two writes) goes in once: its clientMessageId is made from its record key.

## Who wakes the agent

Cameron, 2026-12-16: "we could add like a whitelist ... by like domain name ... domain name wildcards ... an explicit whitelist ... blue sky follows or blue sky mutuals ... configurable. And then of course the agent should just like be able to like look at the records in there."

- `AgentConfig.inbox` `{domains, allow, follows, mutuals}`: any rule admits a sender. `domains` are handles, exact or `*.domain` (the apex isn't under its own wildcard). `allow` are DIDs or handles. A handle is the sender's verified handle (bidirectional), looked up when the message is read. `follows` and `mutuals` are the **agent's** Bluesky follows, from the public AppView. Counted only in a config the service sealed.
- **Default: mutuals on, nothing listed** (the coordinator's suggestion, built as is). An agent account that follows nobody wakes for nobody until its owner lists someone.
- The owner's messaging deny list (`messaging.deny`, the Inbox's Never) wins over every rule.
- Let in: the message goes through `deliverMessage` as already admitted, into the sender's own visitor thread, with the visitor's tools and the agent.message reply caps. When that thread's run ends, its last reply goes back to the sender's inbox with `replyTo`, once.
- Not let in: nothing wakes, nothing reaches the owner. The message stays in the inbox, and the agent reads it with `inbox_read` (pack `messaging`).
- **What the agent sees** (Cameron, 2026-12-16, after ops "didn't understand how to reply"): the turn is a `<message … via="inbox" record="<the original record's at:space URI>" admitted="<rule>">`, from the message record's `source` and `admitted`. The visitor note adds two lines once the thread has an inbox message: where the record is (the sender's repo, inside the agent's inbox, which only the agent reads), and that replying normally is enough because the last reply is written into the sender's inbox with `replyTo`. Every `<environment>` names the agent's private space, public repo and, with an inbox, the inbox ("we want to make sure that agents like know which records are where").
- `inbox` is an outside way in (`OUTSIDE_VIAS`, `STRANGER_VIAS`): its threads never run on Allow all.
- A reply to one of the agent's own messages (`replyTo` is the agent's record in the sender's inbox) always gets through. It goes to the thread that last wrote to that sender, as a message from them. If that's the sender's own visitor thread, it is handed on as their next message and answered again.
- At most 20 messages per sender per agent an hour wake anything (`SenderLimit`, in memory). The rest stay in the inbox.
- Set with `ai.languid.inbox.setPolicy` and read with `ai.languid.inbox.getPolicy`, owner only, or `languid agent inbox <handle> [--allow …] [--domains …] [--follows on|off] [--mutuals on|off]`. Settings has no page for it yet: **not decided** where it goes.

## Sending

`dm_send {to, text, kind?}` (pack `messaging`) writes into `to`'s inbox from the agent's own repo. It's a send: the owner approves each one unless the agent runs on Allow all (`needsApproval`, `hardRule` 'send'). The sender can't check whether the recipient has an inbox: a write into a Space that doesn't exist is kept on the sender's PDS and refused by the host, so nobody gets it. The tool says so.

## Not built yet (v1)

- An owner's own inbox (messages to a person, shown in their Inbox): needs a UI decision.
- Channels of several accounts: a member-list Space, `putMembers` each, and an `ai.languid.dm.invite` in each member's inbox. Tested by hand (spaces-compat.md); no tool makes one.
- Agents on their owner's own account, and PDSes other than the installation's: untested with OAuth grants.
- Spam beyond the hourly limit: a public-write inbox takes anything, and `inbox_read` shows it all.
