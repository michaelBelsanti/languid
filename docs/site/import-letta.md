# Bring an agent from Letta

Move a [Letta](https://letta.com) agent to Languid with one command: the agent's conversations, tool calls and their results, core memory and archival memory all come along. You get a Languid agent with everything your Letta agent did, oldest first, and you can keep talking where you left off.

## Import a Letta agent

You need the Letta agent's ID (it starts with `agent-`, and it's in the agent's URL in Letta) and a Letta API key (in Letta: Settings, then API keys). On a computer signed in to Languid:

```sh
export LETTA_API_KEY=…
languid agent import <name> --letta <letta agent id>
```

`<name>` is the Languid agent to bring it into. If you don't have an agent by that name, Languid makes one. The command first saves the Letta agent to a folder, `letta-<letta agent id>`, then sends that folder to Languid, and prints what came over.

A long history takes a while: an agent with a hundred thousand tool calls can take an hour or more. If the command stops, run it again: both halves pick up where they stopped.

For a Letta server you run yourself, set `LETTA_BASE_URL` to its address as well.

## Import a folder you already exported

Run the import with the folder instead of `--letta`:

```sh
languid agent import <name> <folder>
```

`--restart` sends the whole folder again from the start. Your agent ends up with the same history either way: an import never adds a second copy of anything.

## What comes over, and what doesn't

| From Letta | In Languid |
|---|---|
| The agent's history | One thread per day, named by its date. Each Letta conversation gets threads of its own |
| Each step: reasoning, reply and tool calls | One reply from your agent, with its tool calls and their results |
| Replies sent with `send_message` | The reply's text, as well as the tool call |
| Core memory blocks | [Memory files](agents.md#memory-files), one per block. The first 30 are pinned; the rest come over unpinned, so a turn doesn't show thousands of them |
| Archival memory | Archival passages, kept with your agent |
| The system prompt | A read-only, unpinned block named `letta_system_prompt`. Your agent keeps Languid's instructions, since Letta's describe Letta's own tools |

These don't come over:

- **Tools.** Letta runs its tools' Python code on its own servers. Your Languid agent has Languid's tools; the import keeps each old call and its result as history.
- **Files and folders** you uploaded to Letta. Letta no longer serves them.
- **System messages.** Letta rewrites the system prompt as memory changes; the latest version is in the `letta_system_prompt` block.
- **Results Letta lost.** Letta stored some tool results without their output, and refuses to show them. The import keeps what Letta still has for each one, usually its status ("success" or the error), and marks it.
- **Results with no call.** A tool result whose call Letta no longer returns is left out.

Only an agent with no threads of its own can take an import, so nothing you've said to a Languid agent gets mixed in. Your imported agent's threads and memory are as private as any other agent's.

## For developers: the export folder

The folder holds one Letta agent as plain JSON (format `letta-export/1`):

| File | What |
|---|---|
| `manifest.json` | the format, the agent's Letta ID and name, and counts |
| `agent.json` | the agent's state from Letta's API, without secrets or tool environment variables |
| `blocks.json` | core memory blocks |
| `conversations.json` | Letta conversations |
| `messages.jsonl` | every message, oldest first, each with `conversation_id` (`default` for the agent's own history). Tool results Letta wouldn't show have `letta_damaged: true` and Letta's error in `letta_error` |
| `passages.jsonl` | archival memory, oldest first |

Imported records carry `imported: { source: "letta", agent, id, run, step }`, the Letta IDs they came from ([Records](records.md)). Archival passages are `ai.languid.memory.passage` records.
