# Agents and memory

How an agent is put together, so you know what it remembers, where your conversations go, and what you can change.

An agent is its own atproto account, with a handle like `scout.languid.ai`. Its memory, conversations and settings are stored as records in a private space that belongs to you. Any client you use reads from the same records: pi, the browser chat, Discord and `languid run`. So the agent is the same agent wherever you talk to it.

You can also give it a display name, like "Scout", on its settings page under **Name**. Languid shows the display name with the handle under it, and saves it to the agent's public atproto profile (`app.bsky.actor.profile`), so Bluesky shows it too. The handle doesn't change.

To look at those records directly, open the agent's **Records** page at `/agents/<name>/records`. It's a navigator like pds.ls: the agent's private space (what it writes, and what you write into it) and both public repos, then each collection, then each record as JSON. AT URIs, DIDs and references such as a message's `thread` or a tool call's `message` are links, and each record lists the records that point at it. Paste an `at://` URI to jump straight to it.

## Make an agent

```sh
languid agent create scout
```

You can have up to 5 agents. Names are shared across the service, so if a name is taken, pick another. To start on a particular model, add `--model provider/id`. See [Models](models.md).

## Threads

A thread is one conversation. Every pi session, browser chat thread, and Discord channel or thread is its own Languid thread.

- **Threads run at the same time.** Your agent can work in one thread while you talk to it in another.
- **One turn at a time in each thread.** A message you send while the agent is working joins its current turn, and the agent answers it before it stops.
- **Pick up anywhere.** In pi, `/threads` lists every thread, including ones you started on another computer or in the browser, and opens the one you pick. `/threads new` starts a fresh one.

Threads don't share messages. What carries from one thread to the next is the agent's memory.

## Memory blocks

A block is a labelled piece of text the agent keeps and edits itself. A new agent has three:

| block | what it's for | pinned |
|---|---|---|
| `persona` | who the agent is and how it works | yes |
| `owner` | what it knows about you | yes |
| `notes` | longer-lived facts it doesn't need every turn | no |

Your first agent also starts with `onboarding`, the setup steps it walks you through, starting with connecting a computer. It unpins that block when you're done or tell it to skip setup; pin it again on its Memory page if you want it back.

A **pinned** block is shown to the agent in full on every turn, in every thread. An **unpinned** block shows up only as its label and description, and the agent reads it when it needs it. Pinning keeps important things in front of the agent. Unpinning saves room in its context window.

The agent creates, edits, pins and unpins its own blocks. If you want it to remember something, tell it. "Remember that I deploy from a worktree" is enough. You can read its blocks, and pin or unpin them, on the agent's **Memory** page at `/agents/<name>/memory`, linked from the chat beside Settings and Evals.

## Instructions

The agent's instructions are its system prompt: who it is and how it works. They're sent at the start of every turn, ahead of its pinned blocks. Edit them on the agent's settings page, under **Instructions**.

Use the instructions for how the agent should behave. Use blocks for what it knows, which it can update itself.

## Long threads

When a thread gets close to the model's context window, Languid summarizes its older messages so the conversation can keep going. Nothing is deleted: every message stays in the agent's records, and the summary only changes what the model is sent. Just before this happens, the agent is warned so it can save anything important to its blocks.

In pi, `/compact` summarizes the thread now. You can tune when summaries happen on the agent's settings page, under **Long threads**.

## Settings page

Every agent has a settings page at `/agents/<name>/settings`. Open it from the chat's header. It covers the display name, model, instructions, long threads, background jobs, which computers the agent may use, [what runs without asking](computers.md#what-runs-without-asking), and what its scripts may read.
