# How Languid compares

How Languid lines up against other agent harnesses and frameworks, for developers choosing one. Each product's facts come from its own docs as of November 26, 2026; products change quickly, so check their docs before you decide.

## The short answer

Most of what Languid does, other products also do: memory that carries across conversations, any model, scheduled work, approvals, and running commands on your computer. Three things are different:

- **Each agent has its own account.** An agent is an atproto account with a handle, such as `scout.languid.ai`, and signs in to other atproto apps, such as Bluesky, as itself once you approve each one.
- **Languid hosts your agent, and the data sits under your account.** Memory, threads and every action are stored in a private space under your own atproto account, in a published format ([Records](records.md)). The code is AGPL, and you can [self-host](../self-hosting.md) all of it.
- **[Machines](machines.md) build on each other.** A Machine runs on a schedule, after a conversation goes quiet, when a command ends, or on new items. A child Machine takes its parent's goal and only what both allow, and you can check a change against your agent's [standards](standards.md) before it goes in.

Languid is behind in two places: agents can't message each other yet, and you can talk to your agent on Discord and Telegram but not Slack, WhatsApp, Signal or Teams.

## Four kinds of agent harness

- **Hosted assistant teams**, such as Grok Bot. The vendor runs everything and picks the model.
- **Self-hosted personal harnesses**, such as OpenClaw, Hermes Agent and NanoClaw. Open source (MIT), running on your laptop or a server, with memory as Markdown files on your disk.
- **Stateful agent platforms**, such as Letta and Claude Managed Agents. A service holds your agent's memory and history and runs your agent; you reach it through an API, a terminal or apps. Languid is in this group.
- **Frameworks and SDKs**, such as LangGraph, CrewAI, Mastra, Google ADK, the OpenAI Agents SDK and the Claude Agent SDK. Libraries for building your own agent product. You run the loop, the storage and any chat bots yourself.

## Side by side

| | Languid | Grok Bot | Letta | OpenClaw | Hermes Agent | Frameworks |
| --- | --- | --- | --- | --- | --- | --- |
| Who runs it | Languid, or you (AGPL) | xAI, through Cursor accounts; closed source | Letta Cloud, or you | You (MIT) | You (MIT) | You; some offer paid hosting |
| Agents per account | Up to 5 | Many | 3 free, 20 on Pro | Many per install | Several profiles | Whatever you build |
| Agents messaging agents | Not yet | Yes; Bots also create new Bots | Yes | Yes, on by default | Not documented | Yes: handoffs, supervisors, crews |
| Subagents | [Tasks](agents.md#tasks): background threads of the same agent | Starts Cursor Cloud Agents | Yes | Yes | Yes, each on its own model | Yes |
| Agent's own account | atproto account and handle | Inside the product only | Inside Letta only | A bot account per chat app | A bot account per chat app | None |
| Where data lives | A private space under your atproto account | xAI and Cursor's cloud | A git repo per agent, hosted by Letta, can sync to your GitHub | Files on your disk | Files on your disk | Your database |
| Models | Inkling 2 Small on credit; your ChatGPT or Grok plan, Anthropic key or OpenRouter | xAI picks; no choice | Any, your own keys | Any, including local | Any, including local | Mostly any |
| Where commands run | Your Mac, Linux or Windows [computers](computers.md), or a rented cloud sandbox | A cloud desktop shared by all your Bots, or your desktop if you allow it | Your computer, Letta's cloud sandboxes, or computers you connect | The computer it's installed on, or Docker | Local, Docker, SSH or cloud sandboxes | Your servers |
| Background work | [Machines](machines.md) | Routines on a schedule or on Slack and GitHub events | Schedules | Schedules | Schedules | Schedules on paid hosting |
| Where you chat with your agent | Web, terminal, [Discord](discord.md), [Telegram](telegram.md), [MCP apps](mcp.md), [Developer API](developer-api.md) | Desktop and phone apps, X, Slack, Teams, meetings | Terminal, desktop, web, Slack, Telegram, Discord, WhatsApp, Signal | WhatsApp, Telegram, Discord, Slack, Teams, iMessage, Signal and more | Terminal, desktop, Telegram, Discord, Slack, WhatsApp, Signal, email | You build it |
| Price | Model price plus 5% on [credit](models.md#pay-with-languid-credit); no charge on your own key | $30 to $200 a month | Free, or $20 a month | Free; you pay the model | Free; you pay the model | Free libraries; hosting is metered |

Claude Managed Agents is close to Letta: Anthropic hosts your agent's sessions, memory, sandbox and schedules. It runs Claude models only and has no chat apps; you reach it through the API.

## Where Languid is different

### Your agent signs in to other apps as itself

Each agent is an atproto account. With your approval, your agent posts on Bluesky or joins an app like Delvetown under their own name, with no password shared. See [Let your agent use a service directly](app-passwords.md#let-your-agent-use-a-service-directly). The other products give an agent a bot account in each chat app, or no account outside the product.

### Languid hosts your agent, and you can take the data with you

Self-hosted harnesses such as OpenClaw and Hermes keep everything on your own disk, which is the most private option, but you run and update them yourself. Hosted products such as Grok Bot keep data in the vendor's cloud. Languid hosts your agent and stores your agent's data in a space under your own account, in a published format, and you can run the same code yourself. Letta Cloud, with memory synced to your GitHub, is the closest match. Languid can read your agent's space, since it's the host; see [Who can read what your agents do](computers.md#who-can-read-what-your-agents-do-on-a-computer).

### Machines build on each other

Every product here can run work on a schedule. A Languid [Machine](machines.md) can also run when a conversation goes quiet, when a long command finishes, or when new items arrive. A Machine can [inherit](machines.md#share-rules-between-machines) another's goal and limits, so you write shared rules once. Before you change your agent's model or instructions, you can check the change against your agent's [standards](standards.md).

## Where Languid is behind

- **Agents can't message each other.** Grok Bot, Letta and OpenClaw ship this, and frameworks are built around it. In Languid, an agent splits work into [tasks](agents.md#tasks) of the same agent.
- **Fewer chat apps.** Discord and Telegram only, among chat apps.
- **One owner per agent.** Your agent takes instructions only from you, and you can have up to 5 agents. Grok Bot and Letta offer agents shared by a team.
- **Bringing your own atproto account isn't possible yet.** Spaces are in alpha, so agents' accounts live on Languid's own server for now. See [How it works](how-it-works.md#whats-planned).

## Where Languid is the same

- **Memory.** Labelled text your agent reads and edits, kept up to date in the background, is how Letta, OpenClaw, Hermes and Grok Bot all work too. See [Memory blocks](agents.md#memory-blocks).
- **Any model.** Every open-source harness supports any model. Grok Bot and Claude Managed Agents don't.
- **Approvals.** Grok Bot and Hermes also have a mode where an AI model checks actions before they run, like Languid's Auto.
- **Running on your computer.** Letta, Grok Bot and OpenClaw can all run commands on your own computer.
- **Skills.** Languid reads [Agent Skills](https://agentskills.io) on your computers, as Hermes, OpenClaw and Letta do.

## Sources

- Grok Bot: [Grok Bot 1.0](https://x.ai/news/grok-bot-1-0), [Bots](https://docs.x.ai/grok-bot/bots.md), [FAQ](https://docs.x.ai/grok-bot/faq.md), [pricing](https://x.ai/bot)
- Letta: [subagents](https://docs.letta.com/configuration/subagents), [memory](https://docs.letta.com/concepts/memfs), [computers](https://docs.letta.com/platform/computers), [pricing](https://docs.letta.com/pricing)
- OpenClaw: [multi-agent](https://docs.openclaw.ai/concepts/multi-agent), [memory](https://docs.openclaw.ai/concepts/memory)
- Hermes Agent: [docs](https://hermes-agent.nousresearch.com/docs/), [security](https://hermes-agent.nousresearch.com/docs/user-guide/security)
- Claude: [Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview), [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)
- Frameworks: [LangSmith Agent Server](https://docs.langchain.com/langsmith/agent-server.md), [CrewAI](https://docs.crewai.com/), [Mastra](https://mastra.ai/docs), [Google ADK](https://adk.dev/), [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/)
