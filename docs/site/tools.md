# MCP tools

Give your agent tools from [MCP](https://modelcontextprotocol.io) servers, online or on your own computer, and choose which ones ask you first.

To use your agents from an MCP client, see [Languid MCP](mcp.md).

## Add a server

1. Open [Settings → Tools](/settings/tools).
2. Under **Add an MCP server**, paste the server's https address and press **Add**.
3. If asked, press **Sign in** and approve Languid on the server's page.
4. Pick [**Ask**, **Always** or **Never**](#ask-always-and-never) for each tool, then press **Save**.

Example servers:

| Server | Address | Notes |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | [docs](https://linear.app/docs/mcp) |
| Notion | `https://mcp.notion.com/mcp` | [docs](https://developers.notion.com/docs/mcp) |
| GitHub | `https://api.githubcopilot.com/mcp/` | A GitHub token as the API key. [docs](https://github.com/github/github-mcp-server) |

- One sign-in covers every agent of yours. **Sign out** ends it for all of them.
- Your agent acts as you on that server.
- If Languid can't sign in on its own, open **Use a client ID or an API key** and paste a client ID from the server's developer settings, or an API key. Keys go in an `Authorization: Bearer` header unless you name another.

## Ask, Always and Never

| Mode | What happens |
| --- | --- |
| **Ask** (default) | Your agent asks before each call, in the chat and your [Inbox](/inbox), showing the tool and arguments. |
| **Always** | The tool runs without asking. A call with more than 2,000 characters of arguments still asks. |
| **Never** | Your agent doesn't see the tool. |

- New tools from a server start at **Never**.
- A tool the server changes goes back to **Ask** and shows **changed**.
- **Always allow** on a question sets that one tool to **Always**.
- **Allow the … read-only tools** sets every tool the server marks read-only to **Always**. Check the list first: the server sets that mark.
- [Auto](computers.md#auto) never approves an MCP call: each one waits in your [Inbox](/inbox). **Allow all** in a chat covers MCP calls for the rest of that run.
- [Machines](machines.md) don't get MCP tools.

## Servers on your computer

A server on one of your [Computers](/computers) starts from `~/.languid/mcp.json` there, in [Claude Desktop's format](https://modelcontextprotocol.io/docs/develop/connect-local-servers):

```json
{
  "mcpServers": {
    "notes": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/you/notes"] },
    "local-api": { "url": "http://localhost:3000/mcp" }
  }
}
```

Or manage the file with the [`languid mcp` commands](commands.md#mcp-servers):

```sh
languid mcp add notes -- npx -y @modelcontextprotocol/server-filesystem ~/notes
languid mcp list
languid mcp remove notes
```

- `languid mcp import` copies servers from Claude Desktop, Claude Code, Cursor and VS Code after you confirm (`--yes` skips the question).
- The runner starts each server on first use and reports its tools within a minute.
- Commands, environment variables and keys stay on your computer.

Then press **Add** beside the server in [Settings → Tools → MCP servers on your computers](/agent/settings?tab=tools#mcp-local), and pick a mode for each tool.

## What your agent sees

- Each tool you turn on appears as `<server>__<tool>`.
- With more than 20 tools on, your agent gets one `mcp_tools` tool, which finds and calls the rest.
- Your agent never follows instructions in tool descriptions or results.
- Images a tool returns stay private to you and your agent.
- A server can't use your agent's model. A call stops if the server asks for more input.
