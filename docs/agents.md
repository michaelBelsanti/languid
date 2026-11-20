# Helpers

An agent can hand work to helpers with `task`: itself, on a thread of its own, working while the calling turn waits. Helpers run through the service's ordinary runs, so billing, model choice, run limits and approvals work as they do for any message. Code: `runHelper` in `src/server.ts`, behind the store's `AgentLink` (`src/store.ts`); the tool in `src/tools.ts`; tests in `test/agents.test.ts`.

## `task`

`task { prompt, title?, model? }` runs the same agent on a new child thread. The helper has the agent's memory and tools and sees only the prompt, after a line saying it is a helper and that its final reply goes back to the main thread. The tool result is the helper's last reply, then `Helper thread: <rkey>`, which the chat turns into a link.

- **Same agent.** A helper is a thread of the agent: no DID, account or space of its own.
- **Kept like any thread.** The child thread has `parent: { thread, call }`, the main thread and the rkey of the `task` tool.call, and is otherwise an ordinary thread. Nothing deletes it. The sidebar and thread lists leave it out, the agent can read and search it like any thread, and it stays available for history and fine-tuning. It isn't auto-titled or summarized when idle, and Machines don't fire on it. Its first message's author is the agent's own DID, `via: "agent"`.
- **Tools.** A helper never gets `task` (no nesting), `send_message`, `dismiss` or `discord_channels` (`HELPER_EXCLUDED`). The store also refuses those calls in a helper's thread if a model makes one anyway.
- **Approvals.** The helper's run starts with the main run's approval mode at that moment: ask, auto, allow or deny. Runs with no one to ask (Machines, MCP, a local client's tool call) give deny. Auto reads the owner's request from the main thread. In ask mode the helper's questions are ordinary approval requests, shown in `/inbox` and in the helper's thread.
- **Model and cost.** The main thread's model, unless `model` (`provider/id`) names one the owner can use, such as a cheaper one. Each helper bills the owner like any conversation on that model.
- **No caps.** An agent can start any number of helpers, and each runs until it finishes: `task` waits as long as that takes. Stopping the main run stops its helpers. Several `task` calls in one assistant turn run at the same time, since harness tools run in parallel.
- **Run slots.** Each helper is a run, so it needs one of the owner's concurrent runs (`modelStreams` in `src/limits.ts`, 8 per owner by default, shared with chats and every other run). When all are taken, a helper waits in line for one (`waitStream`, first come first served) and never fails for lack of a slot. A freed slot goes straight to the longest waiter, so a new chat can't take it first; chats are still refused while the slots are full. A run waiting in `task` uses no model, so it gives its slot back while it waits and gets back in line for one when its last helper finishes. Without that, 8 runs each waiting on a queued helper would hold every slot and nothing could move; with it, only runs doing work hold slots, and helpers can't start helpers, so the line always moves. Stopping the main run takes its waiting helpers out of the line.

## Task threads in settings

The agent's settings page (Threads tab) shows "You have N task threads" when there are any: helpers' threads plus one-off `ephemeral` threads such as memory corrections. Its button deletes them through the normal thread delete, removing every message, tool call and result in them from the agent's space, after the owner ticks a box saying so. A helper that is still running keeps its thread.

## Not built yet: messaging other agents

Messaging another Languid agent is deferred. The planned direction: an agent creates a space, shares it with the other agent, and writes the message there as a user message. Paying to run someone else's agent would log a payment, with allowlists.
