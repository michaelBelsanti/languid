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
| `letta-code` | A conversations folder, one conversation's folder, or a `transcript.jsonl` | `~/.letta/lc-local-backend/conversations` and `~/.letta/transcripts` |
| `letta` | A Letta agent's ID (`agent-…`) for the whole agent ([below](#import-a-letta-agent)), or a `messages.jsonl` of its messages | |
| `atif` | An [ATIF trajectory](trajectories.md), or a file of them one per line | |

## Import a Letta agent

Give the agent's ID, with your Letta API key in `LETTA_API_KEY`, and the whole agent comes over: conversations, tool calls and their results, core memory and archival memory.

```sh
export LETTA_API_KEY=…
languid import letta <letta agent id> --agent <name>
```

If you don't have an agent called `<name>`, Languid makes one; an agent that already has threads of its own can't take this import. The command reads the Letta agent a page at a time and sends each page as it goes, so an agent of any size fits. If it stops, run it again: it picks up where it stopped, and nothing is sent twice. What it has read is kept in `~/.languid/letta/<letta agent id>` until then; `--restart` reads the agent again from the start. `--dry-run` reads and counts everything and sends nothing. For a Letta server you run yourself, set `LETTA_BASE_URL` too. An export folder made by an older Languid can be given instead of the ID.

### Import speed

An import is background work. When your agent writes as your own account, Languid uses at most about a third of that account's write allowance on its server (by default, a server allows about 1,600 new records an hour and 11,600 a day), so your agent's own replies and memory always have room. A long history can take days on such an account; the command says when it's waiting, and you can stop it and run it again later. An agent account Languid made isn't limited this way.

| From Letta | In Languid |
|---|---|
| The agent's history | One thread per day. Each Letta conversation gets threads of its own |
| Each step: reasoning, reply and tool calls | One reply, with its tool calls and their results; replies sent with `send_message` show as text too |
| Core memory blocks | [Memory files](agents.md#memory-files). The first 30 are pinned |
| Archival memory | Archival passages, under `archive/` in your agent's memory |
| The system prompt | A read-only block, `letta_system_prompt` |

Tools, uploaded files and folders don't come over. Tool results Letta stored without their output keep what Letta still has, usually their status.

## Choose what to import

- `--since 2026-06-01` imports only conversations changed on or after that date.
- `--project <text>` imports only conversations from a project folder (or with a title) that contains the text.
- `--dry-run` reads the conversations on your computer and counts the messages and tool calls, without uploading anything.

## How much at once

Languid writes your conversations while they upload and removes each uploaded part once it's written, so a history of any size goes as one import. When the upload gets ahead of the writing, the command waits for it and goes on by itself, however long that takes (see [Import speed](#import-speed)). If the service has no room for more right now, the command says so and nothing from that import is kept. An upload that stops for an hour is marked abandoned and its uploaded parts are removed; what it saved stays, and running it again goes on from there.

Only what Languid reads is uploaded. For Claude Code, that leaves out pasted images (the message still says how many there were), the tool's own copies of results already in the conversation, and log lines such as API requests and attachments, often more than half of the folder. The command shows how much it sends of what's on disk.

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

The first lists your latest imports; the second shows one, with when it last moved and, while it waits for your account's write allowance, until when. A file the import couldn't read is listed with the reason, and the rest of the import goes on.

To stop an import, `languid import cancel <job>` (or just `languid import cancel` when one is going). What it saved stays.

Imported conversations show their tool in `languid thread list <handle>`; `--source claude-code` lists only those.
