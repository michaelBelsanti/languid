# Export trajectories (ATIF)

For developers who train or study agents: download any of your agent's threads as a trajectory in [ATIF](https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md). ATIF is the Agent Trajectory Interchange Format that [Harbor](https://harborframework.com) and its tools read.

A trajectory is one JSON file that lists each step of a thread in order. Each step says what the model was given, what it answered, which tools it used and what came back.

Only you, the agent's owner, can export. The file holds everything in the thread. Treat it like the thread itself. API keys, tokens and passwords in the thread are replaced with `[key]`, `[token]` or `[redacted]` in the file, and in training data and eval cases made from it.

## Export one thread

Run this on a computer signed in to Languid, with the thread's key from its URL (`?thread=<key>`):

```sh
languid thread export <agent> <thread> > trajectory.json
```

The file is one ATIF v1.8 trajectory. Tasks your agent started from the thread are inside it, under `subagent_trajectories`.

## Mark a thread as good

In the menu under a thread's name, choose **Mark as good**. The mark covers the thread through the last completed reply. To move the mark to a later reply, choose **Remove good mark**, then mark the thread again.

From the terminal:

```sh
languid thread mark-good <agent> <thread> --note 'A useful example'
languid thread unmark <agent> <thread>
```

An export still contains the entire thread. For a marked example, take only the steps up to and including `extra.trace_mark.through_step_id`. The mark also holds `kind` (`good`), `at`, the message URI and CID in `through`, and any `note`. A mark alone never starts training or labels later replies.

`ai.languid.thread.mark` takes `agent` and `thread`. Send those alone for status. To save, add `good: true` and the returned `message` key. To remove, add `good: false` and the returned `through` key. If the reply changed, read the status again before deciding. Each mark is an `ai.languid.train.mark` record in the owner's private holdout Space. An older sign-in may need a new grant to save marks or include them in exports.

## Export every thread

```sh
languid agent export <agent> > trajectories.jsonl
```

Each line is one thread's trajectory. Task threads aren't on lines of their own: each is inside the thread that started it.

## Export from your own code

Call `GET /xrpc/ai.languid.conversation.exportTrajectory?agent=<name>&thread=<key>` with your sign-in, as in the [Developer API](developer-api.md). The answer is `{ "trajectory": { … } }`. The [lexicon](../../lexicons/ai.languid.conversation.exportTrajectory.json) describes it.

## What each step holds

| Step | From | Holds |
|---|---|---|
| `system` | the system prompt | the exact prompt the model was sent. A new system step appears whenever the prompt changes, for example when the date changes. |
| `user` | your message, a routine's message, or a finished task's result | the text, who sent it and from which app |
| `agent` | one model call | the answer, its reasoning text, the reasoning effort, each tool your agent used with its arguments and output, tokens, and cost in US dollars |

`agent.tool_definitions` lists the tools the model was offered, in OpenAI's function format.

Languid adds what ATIF has no field for under `extra`:

- **Who allowed each action.** `tool_calls[].extra.decision` says whether you answered, the Auto check approved it, one of your rules decided, or the run allowed everything. Auto's own verdict is kept even when you then answered.
- **What the model saw.** `system_sha256`, `tools_sha256` and `permissions_sha256` on each agent step identify the prompt, tool list and permissions of that call. `extra.permission_snapshots` at the top holds each permissions version: the approval mode, the script rules, each computer's rules and each MCP tool's setting.
- **Where it ran.** `extra.env` names the Languid version, the app the message came from, the computer and folder, the routine and the model asked for. `extra.run` names the run the step belongs to and how it ended.
- **How it went.** `extra.outcome` marks a reply you stopped, one that failed, and one you saved as an [eval](evals.md), with your note.
- **Cost and timing.** `metrics.cost_usd` is the model's list price for the call, `metrics.extra.charged_usd` what your credit paid, and `extra.latency_ms` how long the model took to answer.

## How summaries show up

When a thread gets long, Languid replaces its older messages with a summary before the next model call. In the trajectory, that summary is a `system` step with `extra.context_management` set to `{"type": "compaction", "boundary": "replace"}`.

After it come copies of the messages the summary kept, marked `is_copied_context: true`. From any summary step on, the steps are exactly what the model was given. Leave the copies out when you train, as ATIF says.

## Older threads

Languid started keeping each call's system prompt, tools and permissions on November 30, 2026. A thread from before then gets today's system prompt as its first step, marked `extra.reconstructed: true`. It has no tool list. Its messages, tool calls, results and tokens are all exact.

Replies written by languid chat running a model on your own computer are reported by that computer, and don't include the system prompt or tools.

## Eval runs

Each trial of an [eval](evals.md) check keeps its whole run as a trajectory, in the `trajectory` file of its result. The messages a case starts from are marked `is_copied_context`, since the trial didn't write them.
