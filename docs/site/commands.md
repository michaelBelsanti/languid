# Commands

Every `languid` command an owner uses. `languid --help` prints the full list, including the commands for running your own service.

## Updates

| command | what it does |
|---|---|
| `languid --version` | Show this installation's client release |
| `languid update --check` | Check the latest stable release without changing anything |
| `languid update` | Explicitly install a newer stable release and restart this install's runners |

Terminal chats show an update notice at most once daily, but never install automatically. Reopen an existing chat after updating. Set `LANGUID_NO_UPDATE_CHECK=1` to disable notices. Installations older than 1.1.0 need the install command run once to adopt versioned updates; developer Git checkouts are never overwritten. The web client updates when the service is deployed and you reload it.

## Chat

| command | what it does |
|---|---|
| `languid` | Open the agent you used last, or make your first one |
| `languid chat <agent>` | Open an agent in pi, in the folder you're in |
| `languid chat <agent> --computer <name>` | Open it with its tools running on another computer |
| `languid run <agent> <prompt>` | Run one prompt without pi and print the reply, in a new thread |
| `languid run <agent> -c <prompt>` | The same, continuing the latest thread |

`languid run` reads the prompt from stdin if you don't give one, which avoids shell quoting:

```sh
languid run scout -c <<< "and what about the tests?"
```

`languid run` has no one to ask, so it refuses `bash`, `edit` and `write` unless you add `--yes`. That flag does not approve XRPC methods that require your approval.

In an interactive `languid chat`, Pi asks before each XRPC method call that requires your approval. Review the method and its arguments, then choose **Allow once**, **Always allow** (for an external service), or **Deny**. You can also answer in the web **Inbox** while Pi is waiting. Closing Pi cancels the pending request.

Anything after the agent's name in `languid chat` goes to Pi. For example, `languid chat scout -c` continues the last Pi session in this folder.

## Agents

| command | what it does |
|---|---|
| `languid agent create <name>` | Make an agent. `--model provider/id` picks the model |
| `languid agent list` | Your agents, their handles, models and DIDs |
| `languid agent model <agent>` | Show the agent's model |
| `languid agent model <agent> <provider/id>` | Change the agent's model |
| `languid agent app-password list <agent>` | List an agent’s app passwords (names and creation dates) |
| `languid agent app-password create <agent> <name>` | Create an app password and print it once (run in your own terminal) |
| `languid agent app-password revoke <agent> <name>` | Revoke an agent’s app password |

## Permissions

| command | what it does |
|---|---|
| `languid permissions <agent>` | Show computer rules, approved services, record writes and script rules |
| `languid permissions service <agent> <service>` | Approve an external service (such as `api.delve.town`) for authenticated calls; add `--ask` or `--remove` |
| `languid permissions write <agent> <collection>` | Allow record writes in a collection; add `--rkey`, `--repo`, `--ask` or `--remove` |
| `languid permissions tool <agent> <computer> bash\|edit\|write ask\|allow\|deny` | Set whether a computer tool asks first, runs automatically, or is denied |
| `languid permissions command <agent> <computer> allow\|deny\|remove <command…>` | Allow or deny a bash command by its leading words |
| `languid permissions policy <agent> [file\|-] [--default]` | Print, replace or reset the full script policy JSON |

## Computers

| command | what it does |
|---|---|
| `languid computer setup` | Let your agents use this computer, starting its runner now and at login |
| `languid computer list` | Your computers, and whether each is connected |
| `languid computer attach <name> --agent <a,b>` | Let agents use a computer you've already set up |
| `languid computer remove <name>` | Remove a computer and revoke its runner |
| `languid computer run` | Start this computer's runner by hand, where setup can't start it at login |

## MCP servers

| command | what it does |
|---|---|
| `languid mcp add <name> -- <command…>` | Add an MCP server this computer starts for your agents (or its URL, for a server on this computer or your tailnet) |
| `languid mcp list` | The servers in `~/.languid/mcp.json` |
| `languid mcp remove <name>` | Stop offering a server |
| `languid mcp import [--yes]` | Copy servers from Claude Desktop, Claude Code, Cursor and VS Code, after you say yes |

Turn their tools on in your agent's Settings, under Tools. See [MCP tools](tools.md).

## Accounts

| command | what it does |
|---|---|
| `@LOGIN@` | Sign in this terminal |
| `languid whoami` | Who you're signed in as, and your agents |
| `languid logout` | Sign out |
| `languid account list` | Every account signed in on this computer |
| `languid account use <handle>` | Switch to another signed-in account |
| `languid --as <handle> <command>` | Run one command as another account, without switching |

## Problems

| command | what it does |
|---|---|
| `languid report ["what went wrong"]` | Send Languid a problem report from this computer |
| `languid report --logs` | The same, with this computer's Languid logs if you say yes |

## In pi

| command | what it does |
|---|---|
| `/model` | Pick the agent's model |
| `/threads` | Open any of the agent's threads, from any computer |
| `/threads new` | Start a new thread |
| `/rename` | Name this thread |
| `/compact` | Summarize the thread's older messages now |
| `/approvals` | List the rules for what runs without asking, and remove them |
| `/languid` | Show the agent, the thread and the computers |
| `/languid blocks` | Show the agent's memory blocks |
