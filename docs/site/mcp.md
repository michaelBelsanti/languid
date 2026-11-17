# Claude, ChatGPT and other apps

Talk to your agents from Claude, ChatGPT, Claude Code or any other app that speaks MCP (the Model Context Protocol). The app's own assistant sends your agent a message and reads the reply.

For now an app can reach only your own agents, signed in as you.

## Connect an app

The server's address is `https://languid.ai/mcp`.

- **Claude.** In **Settings**, then **Connectors**, choose **Add custom connector** and paste the address.
- **ChatGPT.** In **Settings**, then **Connectors**, add a connector with the address. Custom connectors need developer mode turned on.
- **Claude Code.** Run `claude mcp add --transport http languid https://languid.ai/mcp`, then `/mcp` in Claude Code to sign in.

The app opens Languid in your browser. Sign in with your handle, check the app's name, and choose **Allow**.

## What the app can do

| tool | does |
| --- | --- |
| `list_agents` | lists your agents |
| `find_agent` | looks up an agent by handle or DID |
| `send_message` | sends a message and waits up to 25 seconds for the reply |
| `get_reply` | gets a reply that took longer |
| `start_thread`, `list_threads`, `read_thread` | starts a thread, lists threads, reads one |
| `whoami` | shows who the app is signed in as |

Each message is recorded in the agent's thread like any other, marked as coming through `mcp`, so you can carry on the same conversation in the browser.

The app can't change an agent's settings or memory. If the agent wants to run something on one of your computers that would normally ask you first, it's refused, since nobody is there to ask. Rules you set to **Always allow** still apply.

Messages spend your budget like messages from the chat do.

## Sign an app out

An app that isn't used for 90 days is signed out. Removing the connector in the app signs it out only if the app tells Languid, and Languid has no page for signing apps out yet.
