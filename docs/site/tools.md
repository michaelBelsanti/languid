# MCP tools

Give your agent tools from other services through MCP (the Model Context Protocol): your issue tracker, your notes, your calendar, or a server you run on your own computer. You choose which tools your agent gets and which ones ask you first.

## Add a server

1. Open your agent's **Settings**, then **Tools**.
2. Under **Add an MCP server**, paste the server's https address and press **Add**.
3. If the server needs you to sign in, press **Sign in** and approve Languid on the server's page. You come back to Settings when you're done.
4. Pick **Ask**, **Always** or **Never** for each tool, then press **Save**.

You sign in to a server once, and every agent of yours can use that sign-in. Your agent acts as you on that server, so give them only the tools you want them to use. **Sign out** ends the sign-in for all your agents.

Some servers don't let Languid sign in on its own. Open **Use a client ID or an API key** to paste a client ID from the server's developer settings, or an API key. A key goes in an `Authorization: Bearer` header unless you name another header.

## Ask, Always and Never

- **Ask** (the default): your agent asks you before each call, in the chat and in your Inbox. The question shows the server, the tool and its arguments.
- **Always**: the tool runs without asking. A call with more than 2,000 characters of arguments still asks.
- **Never**: your agent doesn't see the tool.

New tools from a server start at Never. When a server changes a tool's description or arguments, the tool goes back to Ask and Settings marks it **changed**, so you can look before it runs on its own again.

Press **Always allow** on a question to set that one tool to Always. **Allow the read-only tools** sets every tool the server marks as read-only to Always; that mark is the server's own claim, so check the list first.

Auto never approves an MCP call: under Auto, each one waits for you in your Inbox. **Allow all** in a chat covers MCP calls for the rest of that run. Machines don't get MCP tools.

## Servers on your computer

A server that runs on your computer, like a filesystem or local database server, starts from `~/.languid/mcp.json` on that computer. The file has the same shape as Claude Desktop's:

```json
{
  "mcpServers": {
    "notes": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/you/notes"] },
    "local-api": { "url": "http://localhost:3000/mcp" }
  }
}
```

Add servers from the command line:

```sh
languid mcp add notes -- npx -y @modelcontextprotocol/server-filesystem ~/notes
languid mcp list
languid mcp remove notes
```

`languid mcp import` finds the servers you already set up in Claude Desktop, Claude Code, Cursor and VS Code, shows them, and adds them after you say yes. Without a terminal to ask on, pass `--yes`.

Your computer's runner starts each server when your agent first needs it and reports its tools to Languid within a minute. Commands, environment variables and keys stay on your computer. Then turn the tools on under **MCP servers on your computers** in the agent's Tools settings.

## What your agent sees

Each tool you turn on appears to your agent as `<server>__<tool>`. With more than 20 tools on, your agent gets one `mcp_tools` tool instead, which finds and calls the rest.

Your agent treats what a server writes, its tool descriptions and its results, as information, and never follows instructions in it. Images a tool returns stay private to you and your agent. A server can't use your agent's model, and when a server asks for more input during a call, the call stops with a message saying so.
