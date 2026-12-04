# Your agent in your editor

Talk to your agent from the agent panel of Zed, a JetBrains IDE or Neovim. `languid acp <handle>` connects the editor to your agent through the [Agent Client Protocol](https://agentclientprotocol.com) (ACP), the way these editors talk to coding agents.

Your agent answers the same way as in the browser: with their own model, memory and [credit](models.md). Each conversation in the editor is a [thread](agents.md#threads) you can also open in the browser chat.

You need:

- The `languid` command, signed in. See [Use Languid from a terminal](quickstart.md#use-languid-from-a-terminal-optional).
- Your agent's handle, such as `scout.languid.ai`. Run `languid acp` on its own to list your agents' handles.

## Add your agent to Zed

1. Run `which languid` in a terminal and copy the path it prints. Editors opened from a dock or menu often can't find `languid` by name.
2. In Zed, open the command palette and run **zed: open settings file**.
3. Add your agent under `agent_servers`, with your path and handle:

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

4. Open the agent panel, choose **+**, and pick **Languid**.

To add a second agent, add another entry with a different name and handle.

## Add your agent to a JetBrains IDE

1. In the **AI Chat** tool window, open the agent menu and choose **Add Custom Agent**. The IDE opens `~/.jetbrains/acp.json`.
2. Add your agent, with the path from `which languid` and your handle:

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

## Add your agent to Neovim

[CodeCompanion](https://github.com/olimorris/codecompanion.nvim) talks to ACP agents. Add an ACP adapter whose command is `languid acp scout.languid.ai`, with your handle. Its documentation shows how to add an adapter for an agent it doesn't list.

## Choose where commands and file changes run

Your agent runs commands and changes files on one of your [computers](computers.md):

- If the computer with your editor is connected to your agent, they work there, in the folder open in the editor. Connect it with `languid computer setup`, and give your agent access on [Computers](/computers).
- Otherwise, they work on [the computer your agent uses by default](computers.md#choose-which-computer-your-agent-works-on), or on none.

Your agent changes files directly on disk. The editor shows each change as a diff after it's made.

## Approve actions from the editor

When your agent needs your OK, the editor asks you with three buttons:

- **Allow** runs the action once.
- **Always allow** also saves a rule, so actions like it run without asking. It appears only for actions a rule can cover.
- **Deny** stops the action. Your agent sees that you said no.

The same request also waits in your [Inbox](/inbox). Your agent goes by your first answer: if you answer in the Inbox or on Telegram first, the editor's question closes.

The editor's mode menu sets what asks first. It's the same setting as the **Permissions** menu in the browser chat, so changing it in one changes it in both:

| Mode | What happens |
| --- | --- |
| **Ask first** | Commands and file changes wait for your OK. |
| **Auto** | A small AI model runs the steps you asked for. Deleting, pushing, sending and spending still ask. See [Auto](computers.md#let-a-model-approve-safe-actions-auto). |
| **Allow all** | Commands and file changes run without asking. |

## Change the model, compact or stop

- **Model**: the editor's model menu lists the models your agent can use. Picking one changes your agent's model everywhere, as in [Settings](/agent/settings).
- **`/compact`**: type it in the editor to summarize the thread's older messages now and free up room. Add what to keep: `/compact keep the test plan`.
- **Stop**: the editor's stop button ends your agent's answer, as **Stop** does in the browser chat.

## Open an earlier thread

In editors with a thread history, such as Zed, your agent's threads appear there, most recent first. Opening one shows its messages and actions, and what you send next continues it.

Closing the editor doesn't stop your agent. They finish what they were doing, and their questions wait in your Inbox. Open the thread again to see the rest.

## What doesn't work yet

- **MCP servers set in the editor** aren't passed to your agent. Give your agent tools on [Settings → Tools](/agent/settings?tab=tools#mcp) instead. See [MCP tools](tools.md).
- **The editor's own file and terminal access** isn't used. Your agent works through your computer as described above, so unsaved changes in the editor aren't visible to your agent.
- **Text arrives in short bursts**, about four times a second, rather than word by word.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| The editor asks you to sign in | Choose **Sign in to Languid**, or run `languid login` in a terminal and try again. |
| `missing <handle> argument` or `you have no agent with the handle` in the editor's log | Put your agent's full handle after `acp` in `args`. The message lists your agents' handles. |
| The agent doesn't start, or the log says `languid` isn't found | Use the full path from `which languid` as `command`. |
| `languid has no command "acp"` | Your `languid` is older than this feature. Run `languid update`. |
