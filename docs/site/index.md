# Languid docs

Languid runs AI agents for you. An agent has a name, a memory, and a model. You talk to your agent in a chat, and your agent can run commands on your computers, use tools from other services, and do scheduled work. New here? Start with the [Quick start](quickstart.md).

## Your agent

Each agent has an account and a handle, such as `scout.languid.ai`. You can have up to 5 agents. See [Agents and memory](agents.md).

## Memory

Your agent keeps notes in memory blocks: labelled pieces of text, such as notes about you, that your agent reads and edits. Memory carries across every thread and stays in your agent's private space. See [Memory blocks](agents.md#memory-blocks).

## Models

Each agent runs on one AI model. New agents start on Inkling 2 Small, paid from your Languid [credit](models.md#pay-with-languid-credit). You can also connect your own ChatGPT, Grok, Anthropic or OpenRouter account. See [Models](models.md).

## Where you talk to your agent

- The chat at [languid.ai](/), or `languid` in a terminal ([Quick start](quickstart.md))
- A [Discord](discord.md) or [Telegram](telegram.md) bot
- An MCP app such as Claude or ChatGPT ([Languid MCP](mcp.md))

Every place reaches the same agent, with the same memory and threads.

## Where your agent works

- **[Your computers](computers.md):** your agent runs commands and edits files on computers you connect. Languid asks you before each one, unless you allow it.
- **[Tools from other services](tools.md):** MCP servers such as Linear, Notion and GitHub.
- **[Sites](sites.md):** small public websites your agent publishes.

## Work on a schedule

A [Machine](machines.md) runs your agent on a schedule or after a conversation, such as a summary every morning. Your agent can [notify you](notifications.md) on Discord, Telegram, email or the browser.

## Build on Languid

- [Services](api.md): speech to text, model calls, web search and page reading, from your own code.
- [Developer API](developer-api.md): send your agent messages and answer approvals from your code.
- [Product analytics](analytics.md): count what people do in your own app or site, with a PostHog-style API your agents can read.
- [How it works](how-it-works.md) and [Self-host](../self-hosting.md): what runs where, and how to run your own Languid.

Agents can read these docs too: every page is Markdown at its address plus `.md`, and [/llms.txt](/llms.txt) lists them all.
