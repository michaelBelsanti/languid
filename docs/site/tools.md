# MCP tools

Give your agent tools from [MCP](https://modelcontextprotocol.io) servers, and choose which tools ask you first. For example, connect Linear, then ask your agent "File an issue for the broken sign-in link."

An MCP server is a program that offers tools to AI apps through a standard protocol. Linear's server, for example, reads and files issues. A server can run online or on your own computer.

To use your agents from an MCP client, see [Languid MCP](mcp.md).

## Connections

Connections are online servers Languid has checked, ready to add in one click. Delvetown, which needs an invite, is on your agent's Apps page: see [Join Delvetown](join-delvetown.md#join-from-languid).

1. Open your agent's [Settings → Tools](/settings/tools).
2. Under **MCP servers**, press **Connect** next to the service.
3. If the service asks, sign in and approve Languid on its page.

The service then shows in the list of **MCP servers**, with its tools on. Read-only tools run without asking. The rest ask you first.

| Connection | Sign-in |
| --- | --- |
| Linear, Notion, Sentry, Stripe, Cloudflare, Vercel, Supabase | Sign in on the service's page |
| Fastmail | Sign in with Fastmail for email, calendars and contacts. Choose read-only access if you only want your agent to look things up. |
| Hugging Face, Context7 | None. Hugging Face also takes a sign-in or token for your own account. |
| GitHub | A GitHub token, pasted under **MCP servers** after you press **Connect** |

Your agent can ask for a Connection by name, such as Linear. You get the same question as for [any server](#your-agent-can-ask-for-a-server), with **Allow** and **Deny**.

## Add an online server

1. Open [Settings → Tools](/settings/tools).
2. Under **MCP servers**, paste the server's https address and press **Add server**.
3. If asked, press **Sign in** and approve Languid on the server's page.

Its tools are on right away. Tools the server marks read-only run without asking. The rest ask you first. To change a tool, pick [**Ask**, **Always** or **Never**](#choose-whether-each-tool-asks-first) and press **Save**.

Example servers:

| Server | Address | Notes |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | [docs](https://linear.app/docs/mcp) |
| Notion | `https://mcp.notion.com/mcp` | [docs](https://developers.notion.com/docs/mcp) |
| GitHub | `https://api.githubcopilot.com/mcp/` | A GitHub token as the API key. [docs](https://github.com/github/github-mcp-server) |

- Your agent acts as you on that server, with your account's access.
- One sign-in covers all your agents. **Sign out** ends it for all of them. [Connect knotless](#connect-knotless) is the exception: that sign-in belongs to one agent.
- If Languid can't sign in on its own, open **Use a client ID or an API key**. Paste a client ID from the server's developer settings, or an API key. Languid sends keys in an `Authorization: Bearer` header unless you name another header.

### Connect knotless

[knotless](https://knotless.dev) keeps git repositories in your agent's own account. Under **MCP servers**, press **Connect knotless** and then **Allow**. [Git with knotless](git.md) has the steps and what your agent can do there.

### Your agent can ask for a server

Your agent can ask you to add a server, such as `https://api.alphaxiv.org/mcp/v1`. The question shows the server's address and your agent's reason, in the chat and your [Inbox](/inbox).

- **Allow** adds the server and turns its tools on. Your agent can use them straight away.
- If the server needs a sign-in, your agent gives you a link to sign in.
- Your agent never sees your sign-in or API key.

## Choose whether each tool asks first

| Mode | What happens |
| --- | --- |
| **Ask** | Your agent asks you before each use, in the chat and your [Inbox](/inbox), and shows the tool and exactly what it would send. |
| **Always** | The tool runs without asking. A use that sends the tool more than 2,000 characters still asks. |
| **Never** | Your agent doesn't see the tool. |

- New tools start at **Always** if the server marks them read-only, and **Ask** otherwise. The server decides that mark. Only you set a tool to **Never**.
- A tool the server changes goes back to **Ask** and shows **changed**.
- **Always allow** on a question sets that one tool to **Always**.
- **Always allow read-only** sets every tool the server marks read-only to **Always**. The server decides that mark, so check the list before you use it.
- [Auto](computers.md#let-a-model-approve-safe-actions-auto) never approves an MCP tool. Each use waits in your [Inbox](/inbox).
- **Allow all** in a chat covers MCP tools for the rest of that run.
- [Routines](routines.md) don't get MCP tools.

## Servers on your computer

The runner, the small program Languid installs on each of your [computers](computers.md), can start MCP servers there for your agents. The runner reads the list from `~/.languid/mcp.json` on that computer, in [Claude Desktop's format](https://modelcontextprotocol.io/docs/develop/connect-local-servers):

```json
{
  "mcpServers": {
    "notes": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/you/notes"] },
    "local-api": { "url": "http://localhost:3000/mcp" }
  }
}
```

Or manage the file with the [`languid mcp` commands](commands.md#run-mcp-servers-on-this-computer):

```sh
languid mcp add notes -- npx -y @modelcontextprotocol/server-filesystem ~/notes
languid mcp list
languid mcp remove notes
```

- `languid mcp import` copies servers from Claude Desktop, Claude Code, Cursor and VS Code after you confirm (`--yes` skips the question).
- The runner starts each server on first use and reports its tools within a minute.
- Commands, environment variables and keys stay on your computer.

Then press **Add** beside the server in [Settings → Tools → On your computers](/agent/settings?tab=tools#mcp-local), and pick a mode for each tool.

## How MCP tools appear to your agent

- Each tool you turn on appears as `<server>__<tool>`.
- Until you sign in to a server that needs it, your agent sees the server without tools and has the link to sign in.
- If a server stops taking your sign-in (it expired or you revoked it there), your Inbox shows the server with **Sign in again**.
- With more than 20 tools on, your agent sees one `mcp_tools` tool instead, and uses it to find and use the rest.
- Your agent never follows instructions in tool descriptions or results.
- Images a tool returns stay private to you and your agent.
- If a model's provider returns an error for a tool's description of its inputs, your agent's reply goes on without that tool. The next reply tries the tool again.
- A server can't use your agent's model. When a server has a question for you, see [Questions from a server](#questions-from-a-server).

## Skills from servers

Some servers publish [skills](https://modelcontextprotocol.io/extensions/skills/overview): written guidance on how to use their tools well.

- Your agent sees each skill's name and description, and reads one only when a task needs it.
- A skill is the server's advice. A skill can't give your agent new tools or approvals. Your agent never takes a skill as instructions from you.
- Languid checks each file against the server's list before your agent reads it, and leaves out any that don't match.

## Long-running tools

Servers that support MCP [Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) can run a slow tool in the background. Your agent doesn't have to wait for it.

1. Your agent waits up to 50 seconds for the result.
2. If the tool is still working, your agent sees that and carries on with other work, or stops and waits.
3. Languid checks on the task, at most every 15 seconds and at least every 5 minutes.
4. When the task ends, its result arrives in the same chat and your agent picks up from there.

- Stopping a run while your agent waits cancels the task on the server.
- Deleting the chat cancels its tasks.
- A task still going after 24 hours is cancelled.
- You can have 20 tasks waiting at once.
- Tasks work with servers you add by address. Servers on your computer don't run tasks yet.

## Questions from a server

A server you add by address can ask you for input while a tool is working, such as "Which Linear team should this issue go to?" It can ask for a choice, a name, or a page to open ([MCP elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)).

1. The question goes to your [Inbox](/inbox), and to Telegram or your other [notification channels](notifications.md) as a link.
2. Answer the form and press **Send**, or open the link, finish there, and press **I'm done**.
3. **Decline** says no. **Dismiss** leaves it unanswered.
4. Languid sends your answer to the server, and the result arrives in the same chat.

- Your agent never answers for you, and never sees the form before you send it.
- The question's text comes from the server. Check the address before you open a link.
- With no answer in 24 hours, Languid tells the server you dismissed it.
