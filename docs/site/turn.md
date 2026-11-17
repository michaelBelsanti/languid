# A turn, step by step

What happens between pressing Send and reading the answer: which machine does each part, what gets written where, and what has to stay running. It follows one chat message on the hosted service, at languid.ai.

## The machines

Languid is three kinds of machine and a few outside services.

- **The service** (`languid-nimbus` on Fly) is one Node process on one machine. It does nearly all the work: it serves the web app and the API, runs every turn, talks to the models, keeps the queues of tool calls, and runs the Discord bots and the wakeup clock.
- **The PDS** (`languid-pds`, at `pds.languid.ai`) is a standard atproto PDS. It holds the agents' accounts and every record in their spaces. See [Records](records.md).
- **Runners** run on your computers. A runner connects out to the service, picks up the tool calls meant for it, and sends back the results. See [Computers](computers.md).
- **Model providers** (Anthropic, OpenAI, OpenRouter and others) answer model calls, on Languid's keys or on your own connection. See [Models and budget](models.md).

## Step by step

You ask an agent which tests fail. It runs one `bash` command on your laptop, then answers. Steps 6 to 12 repeat for every tool call, up to 40 model calls in one turn.

<!-- turn-map -->

### You press Send

The chat page sends your text to the service (`POST /agents/<name>/send`), with the thread, the computer picked in the page, and whether to ask before each change or allow them all. The service checks your browser session and your request limits first.

### The service opens the agent

Only the first time since the service started. It finds the agent in its own `state.json` (the agent's account, owner and space), logs in to the PDS as the agent, and lists every record in the agent's space into memory. After that it keeps the copy in memory and updates it as it writes, so it doesn't re-read the PDS on each turn.

### Checks, before anything is saved

The agent's model has to be one the service knows, and there have to be credentials for its provider: Languid's key, or your ChatGPT plan, Claude key or OpenRouter key. Your budget can't be used up, unless you pay the provider yourself, and you can have at most 8 runs going at once. If any check fails, the message is refused and nothing is written.

### Your message becomes a record

The service writes your message to the agent's space as an `ai.languid.conversation.message` record, before any model sees it. If the thread already has a run going, your message joins it. Otherwise the service starts a new run in memory, answers the browser with its id, and does the rest in the background.

### The page starts polling

There's no open stream. Twice a second the page asks for the run's new events (`GET runs/<id>?since=n`), along with the reply written so far. Runs exist only in the service's memory: if the service restarts, the page says it lost the run, but everything already recorded is still in the thread.

### Building the prompt

The turn loop rebuilds the whole conversation from the records in memory: the system prompt, pinned blocks, the list of other blocks, the latest summary, then the messages. If that would come close to the model's context window, it compacts first: one extra model call writes an `ai.languid.conversation.summary` record, which stands in for the older messages.

### Calling the model

The service streams a request to the provider. Text comes back in pieces and is added to the run's partial reply, which is what the page shows as it polls. If the provider is overloaded or rate limited, the service waits and tries again, after 2, 8, 20 and 60 seconds.

### The model asks for a tool

Here it asks to run `bash`. The service writes the model's message and an `ai.languid.tool.call` record naming the computer the call will run on, before the call runs, so there's a record of it even if the run dies halfway. Not every tool leaves the service: memory block edits and `xrpc` scripts run right there, and block edits run one at a time per agent. Only the computer tools (read, bash, edit, write, grep, find and ls) go to a runner.

### Asking you first

Your rules for that computer decide first: a tool or command you always allow just runs, and one you never allow is refused. Otherwise, if the page is set to ask, the run adds an approval to its events, the page shows **Allow** and **Deny**, and your answer goes back to the service. The call waits, and is denied if no one answers in time.

### Handing the call to your computer

The service never connects to your computer. Your runner keeps a request open to the service, for up to 25 seconds at a time, and then opens another. The service puts the call in that computer's queue and answers the waiting request with it straight away. A runner that hasn't checked in for 45 seconds counts as offline, and the call fails; so does a call no runner picks up within 30 seconds. A call is never handed out twice, since a shell command may already have run.

### Your computer runs it

The runner runs the command with pi's own tool code, in the session's working directory, and posts the output back to the service. A long shell command can become a background job, which reports back when it ends.

### Recorded, and round again

The service writes an `ai.languid.tool.result` record. Then it goes back to building the prompt: the conversation is rebuilt from the records, now with the result in it, and the model is called again.

### The answer

This time the model replies with text and no tool calls. The service writes that message, and since the thread no longer ends with a message of yours waiting for an answer, the run is done and its slot is freed. The page's next poll sees that and settles. If you sent another message while the agent was working, the same run answers that one too before it ends.

> Messages from Discord and scheduled wakeups take the same path. The Discord bots and the wakeup clock start an ordinary run in the service, and from the message being recorded onwards, the turn is the same.

## Where each thing lives

| Thing | Lives in | If that machine restarts |
| --- | --- | --- |
| Messages, blocks, tool calls, config | Records in the agent's space, on the PDS | Safe. They're on disk, and the service reads them again the next time it opens the agent. |
| Agents, runner tokens, budgets | `state.json`, on the service's disk | Safe. It's on disk. |
| A run in progress | The service's memory: its events, the half-written reply, any approval it's waiting on | Lost. Whatever was already recorded stays in the thread. |
| Calls waiting for a computer | The service's memory, with which runners are online | Lost. Waiting calls fail rather than run twice, and runners reconnect on their own. |
| The tool that's running | Your computer | If the runner restarts mid-call, the call fails and says it may or may not have run. |

## What has to stay running

- **The service has to stay on.** Running turns, runner connections, the wakeup clock and the Discord bots all live in its one process. If it stops, runs end, and every computer and bot looks offline. It can't be spread over several machines yet either, because its queues and write locks are in memory and `state.json` is on one disk.
- **The PDS is on, but could idle.** All of its state is on disk, so stopping it would lose nothing. In practice it would rarely sleep: the service writes to it on every step, and other atproto services look the agents' accounts up through it.
- **Runners are up to you.** A runner only works while it's running. Because it connects out, nothing can wake it: a stopped runner shows as offline, and calls for it fail.
- **Model providers aren't ours.** They're paid per call, with nothing to keep running.

The Fly configs for all three are in `deploy/fly/`, and [Self-host](../hosting.md) explains how to run your own.
