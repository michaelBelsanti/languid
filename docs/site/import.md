# Import conversations from other tools

Bring your conversations from ChatGPT, Claude Code, Codex, OpenCode, pi, Hermes and other agent tools into a Languid agent with one command. Each conversation becomes a thread in your agent's history. The thread keeps the tool calls, their results and the model's reasoning, as if your agent had run it. Only you and your agent can read imported threads.

## Import a tool's conversations

On a computer signed in to Languid, run `languid import` with the tool's name and your agent's handle:

```sh
languid import claude-code --agent <handle>
```

For Claude Code, Codex, OpenCode, pi, Hermes and `letta-code`, the command reads the tool's usual folder on this computer. For any source, you can give a file or folder after the name:

```sh
languid import chatgpt ~/Downloads/chatgpt-export.zip --agent <handle>
```

The command uploads the files, and Languid writes the conversations while they upload. The command prints what came over at the end. A large history takes a while. If the tool has no conversations on this computer, the command says so and stops.

If this computer runs the [runner](computers.md) (`languid computer setup`), the runner does the import in the background. The command shows how it goes, and Ctrl-C only stops showing it, so you can close the terminal. The import also goes on after the runner restarts or the computer wakes from sleep. `--detach` hands the import over and returns at once. The menu bar or tray icon shows each import while it goes. `--foreground` runs it in the terminal instead.

### Keep a tool in sync

`--sync` also turns on a sync: from then on, your computers with the runner bring that tool's new conversations into the agent as they finish. A conversation counts as finished once it has had no changes for 10 minutes. The runner checks every 5 minutes, and anything it brings is written as part of the same allowance an import uses. A sync never brings conversations from before you turned it on: the import you ran with `--sync` brings those.

```sh
languid import claude-code <handle> --sync   # import now, then keep in sync
languid import sync                          # list the syncs that are on
languid import sync off                      # turn every sync off
languid import sync off claude-code          # or just one tool's
```

Syncs are off until you turn one on, and each is for one tool and one agent. Only you can turn one on. The menu bar or tray icon lists the syncs that are on.

Without the runner, the import runs in the terminal. Keep it open until the upload is done: after that, Languid's servers finish the import even if you close the terminal or Languid restarts. If the command stops early, run it again, and it goes on from there. `--no-wait` returns once the upload is done.

To see what an import would bring, add `--dry-run`. The command reads the files on this computer the same way Languid does, and uploads none of them. Then it sends Languid your agent's name, the tool's name, and two things for each conversation: the tool's own ID for it, such as a Claude Code session ID, and how many messages it has. Languid compares them with your agent's threads and answers with counts:

```
my-agent.example would get 379 conversations (120 threads, 259 subagent runs inside them): 30,512 messages, 28,604 tool calls (338 MB to send of 1,009 MB on disk)
379 conversations: 21 already imported, 2 partly imported (a run completes them), 356 new
```

The messages, tool calls, titles and file paths stay on this computer.

| Source | What to give it | Without a path |
| --- | --- | --- |
| `chatgpt` | The export zip from ChatGPT (Settings, Data controls, Export data), its folder, or `conversations.json` | |
| `claude-code` | A project folder or one session file | `~/.claude/projects` |
| `codex` | A sessions folder or one `rollout-….jsonl` | `~/.codex/sessions` and `~/.codex/archived_sessions` |
| `opencode` | A file from `opencode export <session>`, the storage folder or the database | `~/.local/share/opencode` |
| `pi` | A sessions folder or one session file | `~/.pi/agent/sessions` |
| `hermes` | Hermes's home, its `state.db`, a file from `hermes sessions export`, a `/save json` file, or an older `sessions` folder | `~/.hermes` (or `HERMES_HOME`), with every profile |
| `letta-code` | An agent's ID (`agent-…`) for the agent's memory and conversations ([below](#import-a-letta-code-agent)), the agent's `memory` folder, a conversations folder, one conversation's folder, or a `transcript.jsonl` | `~/.letta/lc-local-backend/conversations` and `~/.letta/transcripts` (`LETTA_CONFIG_DIR` and `LETTA_LOCAL_BACKEND_DIR` change them) |
| `letta` | A Letta agent's ID (`agent-…`) for the whole agent ([below](#import-a-letta-agent)), or a `messages.jsonl` of its messages | |
| `atif` | An [ATIF trajectory](trajectories.md), or a file of them one per line | |

## Import a Letta Code agent

Letta Code keeps each agent's memory as a folder of files on your computer. Give the agent's ID, and the agent's memory and conversations come over:

```sh
languid import letta-code <letta agent id> --agent <name>
```

If you don't have an agent called `<name>`, Languid makes one.

- Each file in the memory folder becomes a [memory file](agents.md#memory-files) at the same path. Files in `system/` are pinned, so your agent reads them every turn, like Letta Code's in-context memory. The first 30 are pinned.
- Each file keeps its description. A long file keeps a limit that fits it, up to 100,000 characters.
- If your agent already has a file at that path with other text, Languid keeps your agent's file and puts the imported one under `letta/`, like `letta/system/persona.md`.
- A local agent's system prompt comes over as `letta/system-prompt.md`, unpinned.
- Run it again to bring what changed. Files that are already there are left alone.
- `--dry-run` counts the memory files and sends nothing.
- A file longer than 100,000 characters comes in parts: the first at its own path, then `<name>.part-2.md` and so on beside it.
- Files that aren't text, and Letta Code's own `.git` and `.letta` folders, stay behind. The command lists what it left out.

Give the `memory` folder instead of the ID to bring only the memory. Without an ID or a folder, the command brings every conversation, and the memory too when this computer has only one Letta Code agent. When it has more, the command lists them with their IDs.

## Import a Letta agent

Give the agent's ID, with your Letta API key in `LETTA_API_KEY`, and the whole agent comes over: conversations, tool calls and their results, core memory and archival memory.

```sh
export LETTA_API_KEY=…
languid import letta <letta agent id> --agent <name>
```

If you don't have an agent called `<name>`, Languid makes one. An agent that already has threads of its own can't take this import: give a new name with `--agent` and Languid makes that agent.

The command reads the Letta agent a page at a time and sends each page as it goes, so an agent of any size fits.

- **If it stops:** run it again. It picks up where it stopped, and sends nothing twice. Until then, what it has read is kept in `~/.languid/letta/<letta agent id>`.
- `--restart` reads the agent again from the start.
- `--dry-run` reads and counts everything and sends nothing.
- For a Letta server you run yourself, set `LETTA_BASE_URL` to its address, for example `http://localhost:8283`. `LETTA_API_KEY` is needed only if that server has a password.
- If Letta Code on this computer has a memory folder for the agent, the memory comes from that folder, as with [`letta-code`](#import-a-letta-code-agent). Letta's own copies of those files are left behind.
- You can also give an export folder made by an older Languid in place of the ID.

| From Letta | In Languid |
|---|---|
| The agent's history | One thread per day. Each Letta conversation gets threads of its own |
| Each step: reasoning, reply and tool calls | One reply, with its tool calls and their results; replies sent with `send_message` show as text too |
| Core memory blocks | [Memory files](agents.md#memory-files). The first 30 are pinned |
| Archival memory | Archival passages, under `archive/` in your agent's memory |
| The system prompt | A read-only block, `letta_system_prompt` |

Tools, uploaded files and folders don't come over. A tool result Letta stored without its output keeps what Letta still has, usually its status.

## Choose what to import

- `--since 2026-06-01` imports only conversations changed on or after that date.
- `--project <text>` imports only conversations from a project folder (or with a title) that contains the text.
- `--dry-run` counts what an import would bring and uploads no conversations ([above](#import-a-tools-conversations)).

## How much at once

A history of any size goes as one import. Languid writes your conversations while they upload, and removes each uploaded part once it's written. When the upload gets ahead of the writing, the command waits and goes on by itself (see [Import speed](#import-speed)).

The command uploads only what Languid reads, and shows how much it sends of what's on disk. For Claude Code, it leaves out:

- pasted images (the message still says how many there were)
- the tool's own copies of results already in the conversation
- log lines, such as API requests and attachments

That is often more than half of the folder.

For Hermes, it leaves out pasted images and the copies Hermes keeps of each message for its own use, such as what it sent to the model and encrypted reasoning.

## Limits on languid.ai

| Limit | On languid.ai |
| --- | --- |
| One import | 16 GB uploaded in all |
| One conversation | 64 MB of files, after what the command leaves out |
| Imports going at once | 2 per account |
| Uploaded parts waiting to be written | 32 MB per import. The command waits while Languid writes them |
| Uploaded parts kept for one account | 1 GB |
| Uploaded parts kept for all accounts | 2 GB, and 512 MB of the server's disk must stay free |

What happens at each limit:

- **An import over 16 GB:** the upload stops with "an import takes at most 16384 MB: split it". Run it again in parts with `--since` or `--project`. The conversations already written stay.
- **A conversation over 64 MB:** that conversation doesn't come over. `languid import status` lists it with the reason, and the rest of the import goes on.
- **A third import:** the command tries again for about a minute. Then it stops with an error that names an import already going. Wait until `languid import status` shows it done, then run the command again.
- **Over 1 GB waiting for your account:** the command says "That import is too big". Import less at once with `--since` or `--project`, or wait until your other import is done.
- **No room for more uploads:** the command says "The service has no room for more imports right now. Try again later." Languid removes that import's uploaded parts. The conversations it already wrote stay. Run the same command again later, and it goes on from there.
- **An upload with no activity for an hour:** Languid marks it abandoned and removes its uploaded parts. What it wrote stays. Run the command again to go on.

## Import speed

An import is background work. When your agent writes as your own account, an import uses at most about a third of that account's write allowance on its server. That leaves room for your agent's own replies and memory. By default, a server allows about 1,600 new records an hour and 11,600 a day.

A long history can take days on such an account. The command says when it's waiting. You can stop it and run it again later. An agent account Languid made has no such limit.

Two imports into the same account share its allowance, and the smaller one goes first, so a few conversations aren't stuck behind a long history. An import that's waiting for the allowance doesn't hold up anyone else's. The command says what an import is waiting for: the allowance and until when, a smaller import going first, or other imports ahead of it on Languid.

## Run an import again

Running the same import again updates the conversations it brought in before, and adds new ones. A conversation that grew since then gets its new messages. A conversation an earlier import stopped partway through gets the rest. Nothing is saved twice.

Each conversation's thread is saved before its messages, so a conversation an import stopped in is already in your agent's history. The thread takes the tool's own title when it has one (Claude Code, ChatGPT, OpenCode and Hermes keep one). Otherwise it takes the first thing you wrote, without the text the tool wrapped around it, attachments, or file paths on your computer.

## What comes over

- **Messages:** what you wrote, and each of the model's replies, with the model's name, token counts and reasoning when the tool saved them.
- **Tool calls and results:** each call with its arguments, and what it returned. A call the tool saved no result for says so.
- **Instructions:** the system prompt or instructions the conversation ran with, when the tool saved them.
- **Subagents:** work a tool handed to a subagent, as a thread inside the conversation that started it. Thread lists leave these out. An import's counts say how many conversations are threads of their own, and how many are subagent runs.
- **Summaries:** where the tool summarized a long conversation, the summary.
- **Where it came from:** the tool, its version, the conversation's own ID and times, and when you imported it. For Hermes, also where the conversation happened, such as `cli`, `telegram` or `discord`.

Images and attached files don't come over. The message says how many there were.

A Hermes conversation leaves out messages you took back with `/undo` or a rewind.

A ChatGPT conversation comes over as you last saw it. Replies you regenerated and messages you edited away are left out.

## What your agent does with imported conversations

Imported conversations sit in your agent's history like any other thread. You can read them, [export them](trajectories.md), and use them on the Training page.

Nothing runs when they arrive. Your agent doesn't reply to them, call tools or send anything. Training data and evals mark imported conversations, so you can keep them or leave them out.

## Check on an import

```sh
languid import status
languid import status <job>
```

The first lists your latest imports, with the runner's on this computer first. The second shows one import: its conversations (threads and subagent runs), messages and tool calls, and how many records it saved of all it makes. It also shows when it last wrote one. While it waits for your account's write allowance, it shows until when. A file the import couldn't read is listed with the reason, and the rest of the import goes on.

To stop an import, run `languid import cancel <job>`, or `languid import cancel` when only one is going. What it saved stays.

`languid thread list <handle>` shows each imported conversation's tool. `--source claude-code` lists only those.
