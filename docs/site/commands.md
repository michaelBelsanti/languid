# Commands

Every `languid` command an owner uses. `languid --help` lists them all, including the self-hosting commands `init` and `serve`, and `languid help <command>` shows one. `languid admin --help` lists the commands for whoever runs a Languid server.

## Update Languid

| command | what it does |
|---|---|
| `languid --version` | Show this installation's client release |
| `languid update --check` | Check for a newer stable release, changing nothing |
| `languid update` | Install the newer stable release and restart this computer's runners |

- Terminal chats show a notice at most once a day; `LANGUID_NO_UPDATE_CHECK=1` turns it off. Reopen chats after updating.
- Installed before 1.1.0? Run the [Quickstart](quickstart.md) install command once. Git checkouts are never overwritten.
- The web app updates when you reload it.

## Chat with an agent

See [Agents and memory](agents.md#use-the-browser-chat) and [Threads](agents.md#threads).

| command | what it does |
|---|---|
| `languid` | Open the agent you used last, or make your first one |
| `languid chat <agent>` | Open an agent in pi, in the folder you're in |
| `languid chat <agent> --computer <name>` | The same, with tools running on another [computer](computers.md) |
| `languid run <agent> <prompt>` | Run one prompt without pi and print the reply, in a new thread |
| `languid run <agent> -c <prompt>` | The same, continuing the latest thread |
| `languid run <agent> --auto <prompt>` | The same, with [Auto](computers.md#let-a-model-approve-safe-actions-auto) approving safe actions. The rest wait in your [Inbox](/inbox) |

- `languid run` reads stdin when you give no prompt: `languid run scout -c <<< "and the tests?"`
- `languid run` can't stop to ask you, so commands (`bash`) and file changes (`edit`, `write`) don't run unless you add `--yes` or `--auto`. `--yes` never approves using an outside service that needs your OK.
- Anything after the agent's name in `languid chat` goes to pi: `languid chat scout -c` continues the last pi session in this folder.
- When pi asks for your OK, pick **Allow once**, **Always allow** (outside services) or **Deny** in pi, or answer in your [Inbox](/inbox). Closing pi cancels them.

## Manage agents

See [Make an agent](agents.md#make-an-agent), [Models](models.md) and [App passwords](app-passwords.md).

| command | what it does |
|---|---|
| `languid agent create <name>` | Make an agent. `--model provider/id` picks the model |
| `languid agent list` | Your agents, with their handles and models |
| `languid agent model <agent>` | Show the agent's model |
| `languid agent model <agent> <provider/id>` | Change the agent's model |
| `languid agent app-password list <agent>` | List the agent's app passwords, with creation dates |
| `languid agent app-password create <agent> <name>` | Create an app password and print it once (in your own terminal) |
| `languid agent app-password revoke <agent> <name>` | [Revoke an app password](app-passwords.md#review-or-revoke-a-password) |
| `languid agent export <agent>` | Every thread as an [ATIF trajectory](trajectories.md), one per line |
| `languid thread export <agent> <thread>` | One thread as an [ATIF trajectory](trajectories.md), its tasks inside |

## Set what runs without asking

The same rules as [Settings → Computers](/agent/settings?tab=computers#rules). See [Choose what runs without asking](computers.md#choose-what-runs-without-asking) and [Approvals for apps](approvals.md).

| command | what it does |
|---|---|
| `languid permissions <agent>` | Show every rule |
| `languid permissions tool <agent> <computer> bash\|edit\|write ask\|allow\|deny` | Make a tool ask first, run without asking, or never run |
| `languid permissions command <agent> <computer> allow\|deny\|remove <command…>` | Allow or deny a bash command by its first words |
| `languid permissions reset <agent> <computer>` | Ask before every `bash`, `edit` and `write` there again |
| `languid permissions service <agent> <service>` | Approve an outside service (such as `api.delve.town`) so your agent can use it signed in. Add `--ask` or `--remove` |
| `languid permissions write <agent> <collection>` | Let scripts write one kind of data. Add `--rkey`, `--repo`, `--ask` or `--remove` |
| `languid permissions policy <agent> [file\|-] [--default]` | Print, replace or reset the full script rules as JSON |

## Manage computers

See [Computers](computers.md), or manage them on [Computers](/computers).

| command | what it does |
|---|---|
| `languid computer setup` | Let your agents use this computer, starting its runner now and at login |
| `languid computer list` | Your computers, and whether each is connected |
| `languid computer attach <name> --agent <a,b>` | Let agents use a computer you've already set up |
| `languid computer remove <name>` | Remove a computer and revoke its runner |
| `languid computer run` | Start this computer's runner by hand |

## Manage MCP servers on a computer

See [MCP tools](tools.md). Turn on their tools in [Settings → Tools](/agent/settings?tab=tools#mcp-local).

| command | what it does |
|---|---|
| `languid mcp add <name> -- <command…>` | Add an MCP server this computer starts for your agents, or its URL on this computer or your tailnet |
| `languid mcp list` | The servers in `~/.languid/mcp.json` |
| `languid mcp remove <name>` | Stop offering a server |
| `languid mcp import [--yes]` | Copy servers from Claude Desktop, Claude Code, Cursor and VS Code, after you say yes |

## Sign in and connect accounts

| command | what it does |
|---|---|
| `@LOGIN@` | Sign in this terminal |
| `languid whoami` | Who you're signed in as, and your agents |
| `languid logout` | Sign out |
| `languid account list` | Every account signed in on this computer |
| `languid account use <handle>` | Switch to another signed-in account |
| `languid --as <handle> <command>` | Run one command as another account, without switching |
| `languid connect` | Your [model connections](models.md#connect-an-account-from-a-terminal): ChatGPT, Grok, Claude, OpenRouter |
| `languid connect <chatgpt\|grok\|claude\|openrouter>` | Connect one: a code for ChatGPT and Grok, an API key for Claude and OpenRouter |
| `languid disconnect <name>` | Disconnect one |
| `languid connect server <name> --url <address>` | Add [your own model server](models.md#connect-your-own-model-server), or change a saved one by its name. Add `--models a,b`, `--bearer`, `--context N`, `--max-tokens N`, `--thinking` or `--images` as needed |
| `languid disconnect server <name>` | Remove one of your own servers |

## Report a problem

| command | what it does |
|---|---|
| `languid report ["what went wrong"]` | Send Languid a problem report from this computer |
| `languid report --logs` | The same, with this computer's Languid logs if you say yes |

## Commands inside pi

Type these in a pi chat, the terminal chat that `languid` opens.

| command | what it does |
|---|---|
| `/model` | Pick your agent's [model](models.md#change-your-agents-model) |
| `/connect [name]` | Connect ChatGPT, Grok, Claude or OpenRouter for your agents. `/login` does the same here |
| `/threads` | Open any of your agent's [threads](agents.md#threads), from any computer |
| `/threads new` | Start a new thread |
| `/rename` | Name this thread |
| `/compact` | Summarize the thread's older messages now. See [Long threads](agents.md#what-happens-when-a-thread-gets-long) |
| `/permissions` | Ask first, [Auto](computers.md#let-a-model-approve-safe-actions-auto) or Allow all, for `bash`, `edit` and `write`. Saved on your agent, like **Permissions** in the browser chat |
| `/auto` | Turn on [Auto](computers.md#let-a-model-approve-safe-actions-auto). `/auto off` goes back to asking first |
| `/approvals` | List the rules for [what runs without asking](computers.md#choose-what-runs-without-asking), and remove them |
| `/languid` | Show your agent, this thread and your agent's computers |
| `/languid blocks` | Show your agent's [memory](/agent/memory) blocks |
