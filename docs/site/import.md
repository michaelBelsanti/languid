# Import conversations from other tools

Bring your conversations from ChatGPT, Claude Code, Codex, OpenCode, pi and other agent tools into a Languid agent with one command. Each conversation becomes a thread in your agent's history, with its tool calls, their results and the model's reasoning, as if your agent had run it. Only you and your agent can read them.

## Import a tool's conversations

On a computer signed in to Languid, run `languid import` with the tool's name and your agent's handle:

```sh
languid import claude-code --agent <handle>
```

For Claude Code, Codex, OpenCode, pi and `letta-code`, Languid reads the tool's usual folder on this computer. For any source, give a file or folder after the name to read that instead:

```sh
languid import chatgpt ~/Downloads/chatgpt-export.zip --agent <handle>
```

The command uploads the files, then follows the import and prints what came over. A large history takes a while; the import goes on even if you close the terminal or Languid restarts, and `--no-wait` returns at once.

| Source | What to give it | Without a path |
| --- | --- | --- |
| `chatgpt` | The export zip from ChatGPT (Settings, Data controls, Export data), its folder, or `conversations.json` | |
| `claude-code` | A project folder or one session file | `~/.claude/projects` |
| `codex` | A sessions folder or one `rollout-….jsonl` | `~/.codex/sessions` and `~/.codex/archived_sessions` |
| `opencode` | A file from `opencode export <session>`, the storage folder or the database | `~/.local/share/opencode` |
| `pi` | A sessions folder or one session file | `~/.pi/agent/sessions` |
| `letta-code` | A conversations folder, one conversation's folder, or a `transcript.jsonl` | `~/.letta/lc-local-backend/conversations` |
| `letta` | A `messages.jsonl` or a list of messages as JSON | |
| `atif` | An [ATIF trajectory](trajectories.md), or a file of them one per line | |

## Choose what to import

- `--since 2026-06-01` imports only conversations changed on or after that date.
- `--project <text>` imports only conversations from a project folder (or with a title) that contains the text.
- `--dry-run` reads everything and counts the conversations, messages and tool calls, without saving anything.

## Run an import again

Running the same import again updates the conversations it brought in before and adds the new ones. A conversation that grew since then gets its new messages; nothing is saved twice.

## What comes over

- **Messages:** what you wrote, and each of the model's replies, with the model's name, token counts and reasoning when the tool saved them.
- **Tool calls and results:** each call with its arguments, and what it returned. A call the tool saved no result for says so.
- **Instructions:** the system prompt or instructions the conversation ran with, when the tool saved them.
- **Subagents:** work a tool handed to a subagent, inside the conversation that started it.
- **Summaries:** where the tool summarized a long conversation, the summary.
- **Where it came from:** the tool, its version, the conversation's own ID and times, and when you imported it.

Images and attached files don't come over: the message says how many there were. A ChatGPT conversation comes over as you last saw it, without the replies you regenerated or the messages you edited away.

## What your agent does with imported conversations

Imported conversations sit in your agent's history like any other thread: you can read them, [export them](trajectories.md), and use them on the Training page. Nothing runs when they arrive: your agent doesn't reply to them, call tools or send anything. Training data and evals can tell imported conversations from the ones your agent had in Languid, and keep or leave them out.

## Check on an import

```sh
languid import status
languid import status <job>
```

The first lists your latest imports; the second shows one. A file the import couldn't read is listed with the reason, and the rest of the import goes on.
