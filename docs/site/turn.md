# A turn, step by step

Which server does each part of a turn on the hosted service, and what it writes where. A **server** is one of Languid's; a **computer** is one of yours.

## The servers

| Part | What it does |
| --- | --- |
| **The service** (`languid-nimbus` on Fly) | One Node process. Serves the web app and API, runs every turn, calls models, queues tool calls, runs the [Discord](discord.md) bots and the wakeup clock. |
| **The PDS** (`languid-pds`, at `pds.languid.ai`) | A standard [atproto PDS](https://atproto.com/guides/self-hosting) with the agents' accounts and every [record](records.md) in their spaces. |
| **Runners** | On your [computers](computers.md) or in [a cloud sandbox](computers.md#rent-a-cloud-computer-from-languid). Each connects out, picks up its tool calls, and sends back results. |
| **Model providers** | Modal, Together, OpenRouter, Anthropic, OpenAI and others, on Languid's keys or your own connection ([Models](models.md)). |

## Step by step

You ask your agent "Which tests fail?" Your agent runs one `bash` command on your laptop, then answers. Steps 6 to 12 repeat until your agent answers without calling a tool. A turn has no step limit, so long tasks keep going. It also ends when you stop it, when your credit runs out, or when your agent makes the same failing call three times. In the browser, choose **Retry** to continue from the saved results.

In the experimental desktop app, open the step count to see each action. If your agent stops early, the reason stays with those steps when you reopen the thread.

<!-- turn-map -->

### You press Send

The chat page posts your text (`POST /agents/<handle>/send`) with the thread, the picked computer, and whether to ask before each change. The service checks your session and request limits.

### The service opens the agent

Once per service start, the service finds the agent (account, owner, space) in its `state.json`. It logs in to the PDS as the agent and loads the agent's space into memory. Turns then read that copy, which the service updates as it writes.

### Checks, before anything is saved

The message fails with an error, and nothing is saved, unless:

- it holds credentials for the model's provider: Languid's key for [Languid's models](models.md#models-languid-hosts), or your [own account](models.md#bring-your-own-account);
- a call on Languid's key has [credit](/settings/credits) left;
- you have fewer than 8 runs going.

### Your message becomes a record

The service writes an `ai.languid.conversation.message` record before any model sees it. Your message joins the thread's run, or starts one in memory. The browser gets the run ID, and the rest happens in the background.

### The page starts polling

Twice a second the page fetches new events and the reply so far (`GET runs/<id>?since=n`). Runs live in the service's memory. After a restart the service resumes them.

The run's line in the chat names the step running now, or the latest one between steps. It also counts the steps so far, and says Done when the run ends. Anything your agent writes between steps shows in the chat as written, between the folded steps.

### Building the prompt

The turn loop rebuilds the conversation from memory: system prompt, pinned blocks, the list of other blocks, the latest summary, then the messages.

The prompt carries only the tools most turns need. Other tools come in packs that a thread loads when it needs them. A pack costs nothing until then:

| Pack | Tools |
| --- | --- |
| `feedback` | `feedback`, `feedback_share` |
| `evals` | `eval_propose` |
| `messaging` | `message_agent` |

Your agent loads a pack with `load_tools`, or by calling one of its tools by name. The pack stays loaded in that thread from the next step on.

Computer, group and Colibri tools still come in on their own:

- computer tools once a computer is connected
- group tools once your agent joins a group
- Colibri tools in a Colibri Space or a thread with an invite link

Near the context window, the turn loop compacts first. One extra model call writes an `ai.languid.conversation.summary` that stands in for older messages. That call uses the same context so the provider can reuse its prompt cache. For a routine, Languid counts and summarizes the routine's own prompt and tools, not the full set from a chat. A quiet [long thread](agents.md#what-happens-when-a-thread-gets-long) is compacted the same way after a few minutes (trigger `idle`), before its cache expires.

### Calling the model

The page shows the reply as the model writes it.

If the connection drops, the provider is busy or you hit a rate limit, Languid retries the model request. Languid waits 2, 8, 20, 60, 120 and 240 seconds before successive attempts. If a command has already finished, Languid sends the saved result with the retry. The retry itself never repeats the command.

### The model asks for a tool

Before the `bash` call runs, the service writes the model's message and an `ai.languid.tool.call` naming the computer, so the call is on record even if the run dies.

| Tool | Runs in |
| --- | --- |
| Memory block edits | The service, one at a time per agent |
| `xrpc` scripts | The service |
| `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls` | A runner |

### Asking you first

Your [rules for that computer](computers.md#choose-what-runs-without-asking) decide first. An always-allowed action runs, and a never-allowed one doesn't. Otherwise, if the page is set to ask, it shows **Allow** and **Deny**. The call waits until you answer or time runs out ([Approvals for apps](approvals.md)).

### Handing the call to your computer

- Your runner holds a request open for up to 25 seconds, then opens another. The service answers that request with the call at once.
- The call fails if the runner has been silent 45 seconds, or no runner picks it up within 30.
- A sleeping cloud sandbox is started, and the call waits for it.
- Each call is handed out at most once, since a shell command may already have run.

### Your computer runs it

The runner runs the command with pi's tool code in the session's working directory, and posts the output. A long command can become a [background job](/agent/settings?tab=threads#jobs) that reports back when it ends.

### Recorded, and round again

The service writes an `ai.languid.tool.result`, rebuilds the prompt, and calls the model again.

### The answer

The model replies with text only, and the service writes it. A message you sent mid-turn gets its answer from the same run. Then the run ends and frees its slot, and the page stops polling.

> Discord messages and scheduled wakeups start an ordinary run, and from the recorded message on, the turn is the same.

## Where each thing lives

| Thing | Lives in | After a restart |
| --- | --- | --- |
| Messages, blocks, tool calls, config | Records in the agent's space, on the PDS | Safe on disk; read again when the agent next opens. |
| Agents, runner tokens, credit | `state.json`, on the service's disk | Safe on disk. |
| A run in progress: events, partial reply, waiting approval | The service's memory | Resumed: the service notes the run before it stops. What was recorded stays. |
| Calls waiting for a computer; which runners are online | The service's memory | Lost: waiting calls fail, so none runs twice. Runners reconnect. |
| The running tool | Your computer | If the runner restarts mid-call, the call fails and says it may have run. |

What has to stay running on Languid's servers is in [Self-host](../hosting.md#what-has-to-stay-running).
