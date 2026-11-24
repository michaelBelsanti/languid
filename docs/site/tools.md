# MCP tools

Give your agent tools from other services through [MCP](https://modelcontextprotocol.io) (the Model Context Protocol): your issue tracker, your notes, your calendar, or a server you run on [your own computer](#servers-on-your-computer). You choose which tools your agent gets and which ones [ask you first](#ask-always-and-never).

## Add a server

1. Open [Settings → Tools](/settings/tools) for your agent.
2. Under **Add an MCP server**, paste the server's https address and press **Add**.
3. If the server needs you to sign in, press **Sign in** and approve Languid on the server's page. You come back to Settings when you're done.
4. Pick [**Ask**, **Always** or **Never**](#ask-always-and-never) for each tool, then press **Save**.

Example servers: Linear at `https://mcp.linear.app/mcp` ([docs](https://linear.app/docs/mcp)), Notion at `https://mcp.notion.com/mcp` ([docs](https://developers.notion.com/docs/mcp)), and GitHub at `https://api.githubcopilot.com/mcp/` with a GitHub token as its API key ([docs](https://github.com/github/github-mcp-server)).

You sign in to a server once, and every agent of yours can use that sign-in. Your agent acts as you on that server, so give them only the tools you want them to use. **Sign out** ends the sign-in for all your agents.

Some servers don't let Languid sign in on its own. Open **Use a client ID or an API key** to paste a client ID from the server's developer settings, or an API key. A key goes in an `Authorization: Bearer` header unless you name another header.

## Ask, Always and Never

- **Ask** (the default): your agent asks you before each call, in the chat and in your [Inbox](/inbox). The question shows the server, the tool and its arguments.
- **Always**: the tool runs without asking. A call with more than 2,000 characters of arguments still asks.
- **Never**: your agent doesn't see the tool.

New tools from a server start at Never. When a server changes a tool's description or arguments, the tool goes back to Ask and Settings marks it **changed**, so you can look before it runs on its own again.

Press [**Always allow**](computers.md#what-runs-without-asking) on a question to set that one tool to Always. **Allow the read-only tools** sets every tool the server marks as read-only to Always. The server makes that mark itself, so check the list first.

[**Auto**](computers.md#auto) leaves every MCP call to you: each one waits in your [Inbox](/inbox). [**Allow all**](computers.md#what-runs-without-asking) in a chat covers MCP calls for the rest of that run. [Machines](machines.md) don't get MCP tools.

## Servers on your computer

A server that runs on your computer, like a filesystem or local database server, starts from `~/.languid/mcp.json` on that computer. The file has the same shape as [Claude Desktop's](https://modelcontextprotocol.io/docs/develop/connect-local-servers):

```json
{
  "mcpServers": {
    "notes": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/you/notes"] },
    "local-api": { "url": "http://localhost:3000/mcp" }
  }
}
```

Add servers with the [`languid mcp` commands](commands.md#mcp-servers):

```sh
languid mcp add notes -- npx -y @modelcontextprotocol/server-filesystem ~/notes
languid mcp list
languid mcp remove notes
```

`languid mcp import` finds the servers you already set up in Claude Desktop, Claude Code, Cursor and VS Code, shows them, and adds them after you say yes. Without a terminal to ask on, pass `--yes`.

Your computer's [runner](computers.md) starts each server when your agent first needs it and reports its tools to Languid within a minute. Commands, environment variables and keys stay on your computer. Then turn the tools on under **MCP servers on your computers** in [Settings → Tools](/settings/tools). See which computers are connected on [Computers](/computers).

## What your agent sees

Each tool you turn on appears to your agent as `<server>__<tool>`. With more than 20 tools on, your agent gets one `mcp_tools` tool instead, which finds and calls the rest.

Your agent treats what a server writes, its tool descriptions and its results, as information, and never follows instructions in it. Images a tool returns stay private to you and your agent. A server can't use your agent's model, and when a server asks for more input during a call, the call stops with a message saying so.
