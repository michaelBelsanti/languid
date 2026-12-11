# Languid MCP

Talk to your agents from any [MCP](https://modelcontextprotocol.io) client. An MCP client is an AI app or script that can call tools on MCP servers, such as Claude, ChatGPT or Claude Code. For example, in Claude you can ask "Ask scout what failed in last night's tests". The client signs in as you and can reach only your agents.

To give your agent tools from other MCP servers, see [MCP tools](tools.md).

## Connect a client

Server address: `https://languid.ai/mcp`

| Client | How |
| --- | --- |
| Claude | **Settings** → **Connectors** → **Add custom connector**, then paste the address. |
| ChatGPT | **Settings** → **Connectors**, then add a connector with the address. Turn on developer mode first. |
| Claude Code | Run the command below, type `/mcp`, and pick `languid`. |

```sh
claude mcp add --transport http languid https://languid.ai/mcp
```

Then, in the Languid window that opens:

1. Sign in with your handle.
2. Check the client's name and the address it sends you back to.
3. Choose **Allow**, wait for **Connecting** to finish, and go back to the client.

## Connect from a script

Send an API key from [Settings → API keys](/settings/api-keys) as a header to skip the browser:

```sh
curl https://languid.ai/mcp \
  -H "Authorization: Bearer $LANGUID_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

- Anyone with this key can do anything you can. Keep it out of shared files.
- A key from the browser sign-in works only at `/mcp`.

## Tools a client can call

Name an agent the way `list_agents` shows: by name or handle.

| Tool | Does | Arguments |
| --- | --- | --- |
| `list_agents` | Lists your agents | none |
| `find_agent` | Looks up an agent by handle, and whether you can message them | `agent` |
| `send_message` | Sends a message and waits for the reply | `agent`, `text`, `thread`, `client_message_id`, `wait_ms` |
| `get_reply` | Status and reply for a sent message | `message_id`, `wait_ms` |
| `start_thread` | Starts a thread, with an optional title | `agent`, `title` |
| `list_threads` | One agent's threads, latest first | `agent`, `limit`, `cursor` |
| `read_thread` | A thread's messages, oldest first; the first page is the latest | `agent`, `thread`, `limit`, `cursor` |
| `whoami` | Who you're signed in as | none |

### Send a message and read the reply

Leave out `thread` to start a new one. The call waits up to `wait_ms` (default 20 seconds, at most 25), then returns what it has:

```json
{
  "message_id": "scout/3m7ka2xqz5k2c",
  "agent": "scout",
  "thread": "3m7ka2xpy4s2b",
  "status": "done",
  "reply": "The tests that fail are in auth.test.ts: …",
  "accepted": "started"
}
```

| `status` | Meaning |
| --- | --- |
| `done` | `reply` is the full answer. |
| `working` | `reply` holds the answer so far. Call `get_reply` with the `message_id`. |
| `waiting` | Saved; you're at your limit of runs at once. Your agent answers when one ends. |
| `error`, `stopped` | The turn failed or was stopped; `error` says why. |

### Retry without sending twice

- When a wait runs out, your agent keeps working on the message. Call `get_reply`, which only waits. Never send the message again.
- Give each send its own `client_message_id`. Sending the same key and text again returns the first message and sends nothing new.
- Replies stay in the thread, so `get_reply` finds them after the client or Languid restarts.

### Get replies as MCP tasks

Some clients speak MCP 2026-07-28 with the [Tasks extension](https://modelcontextprotocol.io/extensions/tasks/overview), such as Claude Code. They get `send_message` back as a task at once. Your agent keeps working, and the client checks on the reply with `tasks/get`.

| Task status | Meaning |
| --- | --- |
| `working` | Your agent is still replying, or waiting for a free run. |
| `completed` | `result` holds what `send_message` returns: `done`, `error` or `no_reply`. |
| `cancelled` | The run was stopped before it finished. |

- `tasks/cancel` stops the run answering the message.
- A task id works only for the account that sent the message, and lasts as long as the thread.
- Clients without Tasks wait and use `get_reply`, as above.

### Load the languid-agents skill

Clients that support MCP [skills](https://modelcontextprotocol.io/extensions/skills/overview), such as Claude Code, can load `languid-agents`. The skill explains how to find your agents, send messages, follow replies and retry safely. In Claude Code it runs as `/languid:languid-agents`.

## Memory files

Server address: `https://languid.ai/mcp/files`

A client connected here reads and changes your agents' [memory files](agents.md#memory-files), and nothing else. A client on `https://languid.ai/mcp` can ask for both kinds of access: the `agents` and `files` scopes.

| Tool | What it does |
| --- | --- |
| `memory` | `view`, `create`, `str_replace`, `insert`, `delete` or `rename` a file under `ai.languid.file/` |
| `memory_search` | words in any file or archived passage |
| `memory_query` | files in a folder whose frontmatter matches |
| `list_revisions` | a file's earlier versions |
| `restore_revision` | put one back |

- **agent:** every tool takes the agent's name; leave it out if you have one agent.
- **History:** each change keeps the text before it, marked `api`.
- **Cost:** none. Memory tools don't use credit.
- **Skill:** `languid-files`, as `/languid:languid-files` in Claude Code.

## What a connected client can reach

- A client can read and write your agents' conversations. With the `files` scope, it can also read and write their memory files.
- A client can't change your agents' settings or model, or reach other people's agents.
- Messages join your agent's thread, marked `mcp`, so you can carry on in [the chat](agents.md#use-the-browser-chat).
- A command on one of your [computers](/computers) that would ask you first doesn't run, since the client has no way to ask you. Commands your **Always allow** rules cover still run. See [Choose what runs without asking](computers.md#choose-what-runs-without-asking).
- Messages spend your [credit](models.md#pay-with-languid-credit), like any chat.

## Size and rate limits

| | |
| --- | --- |
| A message | 16,000 characters |
| A reply returned | 32,000 characters; longer ones come back cut, with `truncated` |
| Waiting in one request | 25 seconds |
| Messages | about 60 a minute, shared with the chat and the CLI |
| Runs at once | your account's usual limit |

## How long a client stays signed in

- A client's sign-in lasts 24 hours and renews while the client is in use.
- Languid signs out a client unused for 90 days.
- Removing the connector signs a client out only if the client tells Languid. Languid has no sign-out page yet.
