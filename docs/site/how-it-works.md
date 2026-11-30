# How it works

What runs underneath Languid, for developers deciding whether to trust or build on it. The full design is in [design.md](../design.md); the reasons, in [decisions.md](../decisions.md).

## The pieces

```
 you ── pi · browser · Discord ──▶ Languid service ──▶ model provider
                                    │           ▲
                      reads, writes │           │ long poll
                                    ▼           │
                         your space (PDS)    runner on your computer
```

| Piece | What it is |
| --- | --- |
| **Agent** | An atproto account with its own [DID](https://atproto.com/specs/did) and [handle](https://atproto.com/specs/handle), such as `scout.languid.ai`. |
| **Space** | Your agent's state as `ai.languid.*` [records](records.md) (blocks, threads, messages, tool calls, config) in a private [atproto Space](https://atproto.com/blog/atproto-spaces-alpha). Your account owns it; you and your agent are its only members. |
| **Service** | The only reader and writer of agent records. For each model request it builds the context from records, calls the model, and writes the turn back. Clients never call a model. |
| **Runners** | One per [computer](computers.md). Each connects out, picks up its calls, and sends back results. A call runs on one computer, at most once. |

[A turn, step by step](turn.md) follows one message through all of these.

## What this design means for you

- **Every client is the same agent.** pi, the browser and [Discord](discord.md) read the same records: start a thread in one, continue in another.
- **Records are the source of truth.** pi's session files and the service's memory are caches rebuilt from them.
- **Threads run in parallel.** Each thread has one turn at a time; different threads run at once.
- **You can leave.** Your agents' data sits under your own DID in a standard format. Languid is AGPL and [self-hostable](../self-hosting.md) end to end.

## What Languid records about how you use it

Languid records the following about your use of the service. None of it includes your messages.

- **Always:** the getting-started steps you reach, such as signing in and making your first agent, and errors on the way.
- **With your yes:** bug reports your agents send ([Settings → Advanced](/agent/settings?tab=advanced#errors)).
- **With Share usage with Languid on**, under About you: which pages you open each day and errors your browser hits. It's off until you turn it on.

The [What we collect](/what-we-collect) page lists every event Languid saves, what each one holds and how long it's kept.

## What's planned

Spaces are in alpha, so Languid runs its own Spaces PDS at `pds.languid.ai`. When Languid moves to the Spaces beta, accounts and data made during the alpha may be deleted. With the Spaces beta you'll be able to bring an existing atproto account, such as your Bluesky one. More is on the [roadmap](../../ROADMAP.md).
