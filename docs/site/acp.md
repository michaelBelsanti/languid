# Agent Client Protocol

Use your agent from any app that speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP). ACP is how an app talks to an AI agent that runs as a separate program. Code editors such as Zed and JetBrains IDEs use it. So do terminal apps, phone apps, Slack and Telegram bridges, tools that coordinate several agents, and your own scripts.

The app starts `languid acp <handle>`, or `languid-acp` for apps that take no arguments, and talks to your agent through it. Your agent answers with the same model, memory and [credit](models.md) as in the browser. Each conversation is a [thread](agents.md#threads) you can also open in the browser chat.

You need:

- The `languid` command, signed in. See [Terminal](terminal.md#install-the-languid-command).
- Your agent's handle, such as `scout.languid.ai`. Run `languid acp` in a terminal to list your agents' handles.

## Add your agent to an ACP app

Every ACP app asks for the same two things: a command and its arguments.

| Setting | Value |
| --- | --- |
| Command | The full path to `languid`. Run `which languid` to find it, such as `/home/you/.local/bin/languid`. |
| Arguments | `acp` and your agent's handle: `acp scout.languid.ai` |

Use the full path. Apps opened from a dock or menu often can't find `languid` by name. The app starts the command itself, so you don't run it in a terminal. To use a second agent, add another entry with that agent's handle.

ACP's [list of clients](https://agentclientprotocol.com/get-started/clients) has hundreds of apps. The sections below set up one of each kind.

### Apps that take no arguments: Sesh

[Sesh](https://sesh.codes) starts agents on your computer from your phone. It runs a program with no arguments, so use `languid-acp`:

1. In Sesh, choose **Add an Agent…**, then **Custom…**.
2. Fill in:

   | Field | Value |
   | --- | --- |
   | Name | `Languid` |
   | Path | The output of `command -v languid-acp`, such as `/home/you/.local/bin/languid-acp` |
   | Interpreter | Leave empty |

3. Pick an agent in the session's **Agent** menu. To start with a particular agent, set the variable `LANGUID_AGENT` in Sesh to that agent's handle.

Sesh can't sign you in. Run `languid login` in a terminal on that computer first.

Without a handle, `languid-acp` starts with `LANGUID_AGENT`, else the agent you last opened, else your first. Changing the **Agent** menu starts a new conversation with that agent.

### Code editors: Zed

Zed, JetBrains IDEs, Neovim ([CodeCompanion](https://codecompanion.olimorris.dev/configuration/adapters-acp)) and Emacs ([agent-shell](https://github.com/xenodium/agent-shell)) all start ACP agents. In Zed:

1. Open the command palette and run **zed: open settings file**.
2. Add your agent under `agent_servers`, with your path and handle:

   ```json
   {
     "agent_servers": {
       "Languid": {
         "type": "custom",
         "command": "/home/you/.local/bin/languid",
         "args": ["acp", "scout.languid.ai"]
       }
     }
   }
   ```

3. Open the agent panel, choose **+**, and pick **Languid**.

If it doesn't start, run **dev: open acp logs** from the command palette.

### Code editors: JetBrains IDEs

1. In the **AI Chat** tool window, choose **⋯** in the upper right, then **Add Custom Agent**. The IDE opens `~/.jetbrains/acp.json`.
2. Add your agent under `agent_servers`, with your path and handle:

   ```json
   {
     "agent_servers": {
       "Languid": {
         "command": "/home/you/.local/bin/languid",
         "args": ["acp", "scout.languid.ai"]
       }
     }
   }
   ```

3. Pick **Languid** in the agent menu.

### Terminals and scripts: acpx

[acpx](https://github.com/openclaw/acpx) sends a message to any ACP agent from a terminal or a script. `--agent` takes the full command, and `exec` sends one message:

```sh
acpx --agent 'languid acp scout.languid.ai' exec 'Summarize what changed in ~/code/app today'
```

Add `--format quiet` to print only your agent's answer, or `--format json` for every update, one JSON object per line. [Toad](https://www.batrachian.ai/) is a terminal chat app for ACP agents.

### Other agents and orchestrators: Mastra and AgentPool

Frameworks that coordinate several agents can call yours as one of them.

In [Mastra](https://mastra.ai/docs/connections/acp), `@mastra/acp` starts your agent as a subagent or a tool:

```ts
import { AcpAgent } from '@mastra/acp'

const scout = new AcpAgent({
  id: 'scout',
  name: 'Scout',
  description: 'My Languid agent',
  command: 'languid',
  args: ['acp', 'scout.languid.ai'],
})
```

In [AgentPool](https://phil65.github.io/agentpool/configuration/node-types/acp-agents/), add your agent to the YAML configuration:

```yaml
agents:
  scout:
    type: acp
    provider: custom
    command: languid
    args: ["acp", "scout.languid.ai"]
```

### Chat bridges and phone apps

Apps that relay ACP agents to Slack, Discord, Telegram or your phone, such as [cc-connect](https://github.com/chenhg5/cc-connect), [Switch](https://github.com/sandbox-quantum/switch) and [Happy](https://happy.engineering/), start any ACP agent by its command. Give them `languid` and the arguments `acp scout.languid.ai`.

### Your own program

Start `languid acp <handle>` and exchange JSON-RPC messages with it, one per line. Write your messages to its standard input. Read its replies and updates from its standard output. Its log goes to standard error. ACP's [SDKs](https://agentclientprotocol.com/get-started/clients#build-an-integration) do this for you, or you can send the messages yourself:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}' \
  '{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"","mcpServers":[]}}' \
  | languid acp scout.languid.ai
```

Then send `session/prompt` with the `sessionId` it returns. When your input ends, `languid acp` answers every message you sent, including your agent's whole reply. Then it exits.

An empty `cwd`, or a folder that isn't on this computer, means the folder `languid acp` started in.

## Run your agent with nobody to answer

A script, a bridge or another agent often has nobody to answer your agent's questions. When your agent needs your OK and the app can't ask, or closes the question without an answer:

- Nothing runs, and the request waits in your [Inbox](/inbox).
- Your agent's reply waits too, until you answer there.

To let unattended work go on without you, choose the mode before you start it. Use the app's mode menu (`session/set_mode` with `auto` or `allow`) or the **Permissions** menu in the browser chat:

- **Auto** runs the steps you asked for, and still asks before deleting, pushing, sending or spending.
- **Allow all** runs every command and file change without asking.

## Choose where commands and file changes run

Your agent runs commands and changes files on one of your [computers](computers.md):

- If the computer running the app is connected to your agent, they work there, in the folder the app sends, such as an editor's open project. Connect it with `languid computer setup`, and give your agent access on [Computers](/computers).
- Otherwise, they work on [the computer your agent uses by default](computers.md#choose-which-computer-your-agent-works-on), or on none.

Your agent changes files directly on disk. Editors show each change as a diff after it's made.

## Approve actions from the app

When your agent needs your OK, the app asks you with three buttons:

- **Allow** runs the action once.
- **Always allow** also saves a rule, so actions like it run without asking. It appears only for actions a rule can cover.
- **Deny** stops the action. Your agent sees that you said no.

The same request also waits in your [Inbox](/inbox). Your agent goes by your first answer. If you answer in the Inbox or on Telegram first, the app's question closes.

The app's mode menu sets what asks first. It's the same setting as the **Permissions** menu in the browser chat. Changing it in one changes it in both:

| Mode | What happens |
| --- | --- |
| **Ask first** | Commands and file changes wait for your OK. |
| **Auto** | A small AI model runs the steps you asked for. Deleting, pushing, sending and spending still ask. See [Auto](computers.md#let-a-model-approve-safe-actions-auto). |
| **Allow all** | Commands and file changes run without asking. |

## Change the model, reasoning, compact or stop

- **Agent**: with `languid-acp`, or `languid acp` with no handle, the app's **Agent** menu lists your agents. Picking one starts a new conversation with that agent.
- **Model**: the app's model menu lists the models your agent can use. Picking one changes your agent's model everywhere, as in [Settings](/agent/settings).
- **Reasoning**: for a model that can reason, the app's reasoning menu lists that model's levels, such as Off, Low, Medium and High. Picking one changes how hard your agent's model thinks everywhere, as the reasoning menu does in the browser chat. Changing the model updates the menu to the new model's levels.
- **`/compact`**: send it to summarize the thread's older messages now and free up room. Add what to keep: `/compact keep the test plan`.
- **Stop**: the app's stop button ends your agent's answer, as **Stop** does in the browser chat.

## Open an earlier thread

In apps with a thread history, such as Zed, your agent's threads appear there, most recent first. Opening one shows its messages and actions, and what you send next continues it.

Closing the app doesn't stop your agent. They finish what they were doing, and their questions wait in your Inbox. Open the thread again to see the rest.

## What doesn't work yet

- **MCP servers set in the app** aren't passed to your agent. Give your agent tools on [Settings → Tools](/agent/settings?tab=tools#mcp). See [MCP tools](tools.md).
- **The app's own file and terminal access** isn't used. Your agent works through your computer as described above. Your agent can't see unsaved changes in an editor.
- **Text arrives in short bursts**, about four times a second.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| The app asks you to sign in | Choose **Sign in to Languid**, or run `languid login` in a terminal and try again. |
| `you have no agent with the handle` in the app's log | Put your agent's full handle after `acp` in the arguments, or in `LANGUID_AGENT`. The message lists your agents' handles. |
| `languid-acp` isn't found | Run `languid` once to add it, or `languid update`. |
| The agent doesn't start, or the log says `languid` isn't found | Use the full path from `which languid` as the command. |
| `languid has no command "acp"` | Your `languid` is older than this feature. Run `languid update`. |
