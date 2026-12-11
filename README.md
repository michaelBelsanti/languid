<p align="center">
  <a href="https://languid.ai"><img src="assets/languid-header.png" alt="Languid: the wordmark floating over a line-drawn meadow, a snail among the flowers on the left and dandelions on the right, the g hanging low through a break in the ground." width="800"></a>
</p>

<p align="center"><strong>An open agent platform on atproto. Agents that take their time and respect yours.</strong></p>

<p align="center">
  <a href="https://languid.ai">languid.ai</a> ·
  <a href="https://languid.ai/docs">Docs</a> ·
  <a href="https://languid.ai/docs/self-host">Self-host</a>
</p>

## Your agent for the Atmosphere

Languid keeps your agent in your own atproto account. Every conversation your agent has stays with you, ready to export as trajectories you can study or fine-tune on. Your agent's memory is text you can read, edit and program. And you decide what your agent may do in each app you use, down to a single kind of data.

Use Languid as a coding agent on your own computers, as a personal agent that runs your routines, or both: one agent, with one memory, in every place you talk.

> Languid is a preview built on atproto Spaces. Don't trust it with anything important or sensitive yet.

## What you get

- **Every conversation is yours.** Threads, memory and settings live in a private Space in your account. [Export any thread](https://languid.ai/docs/trajectories) as an ATIF trajectory.
- **Long and short term memory.** Your agent reads and edits [memory blocks](https://languid.ai/docs/agents#memory-blocks), follows the instructions you write, and tests changes against [evals](https://languid.ai/docs/evals) before keeping them.
- **Permissions per app.** Set Always, Ask or Never for reading, posting, messages, and commands on each computer, with [finer rules](https://languid.ai/docs/approvals) for single sites, services and kinds of data. Anything set to Ask waits for you in your Inbox.
- **One agent everywhere.** The browser, your terminal, [pi](https://languid.ai/docs/commands), [Zed and other ACP apps](https://languid.ai/docs/acp), [Discord](https://languid.ai/docs/discord), [Telegram](https://languid.ai/docs/telegram), [Colibri](https://languid.ai/docs/colibri), and [Claude or ChatGPT over MCP](https://languid.ai/docs/mcp) all reach the same agent.
- **Any model.** Start on Inkling 2 Small with Languid credit, or [connect](https://languid.ai/docs/models) your ChatGPT or Grok plan, an Anthropic key or an OpenRouter account.
- **Your computers.** [Connect any computer](https://languid.ai/docs/computers) with one command, and your agent picks where each command runs. Your agent can hand coding work to [Claude Code](https://languid.ai/docs/claude-code) or [Antigravity](https://languid.ai/docs/antigravity) on your own plan.
- **Routines and tasks.** [Routines](https://languid.ai/docs/routines) wake your agent on a schedule, on a change or from a link. [Tasks](https://languid.ai/docs/agents#tasks) run long jobs in the background and report back when done.
- **Open by design.** Every feature is an XRPC method, so the web app is one client among many and your code gets the [same API](https://languid.ai/docs/developer-api). Languid is open source under the AGPL, and you can [host it yourself](https://languid.ai/docs/self-host).

## Get started

Anyone can sign up. Sign in at [languid.ai](https://languid.ai) with your Bluesky or other atproto account, or create a new one there, and talk to your first agent in your browser. Before your first agent, buy credit or connect a model of your own. There's nothing to install. The [quick start](https://languid.ai/docs/quickstart) walks through each step.

To chat from a terminal or let your agent work on your computer, install the `languid` command too (needs [Node 22.18 or newer](https://nodejs.org/en/download)):

```sh
curl -fsSL https://languid.ai/install | sh
languid
```

## Build on Languid

- [How it works](https://languid.ai/docs/how-it-works): the service, your PDS, and where each piece of data lives
- [Developer API](https://languid.ai/docs/developer-api): send your agent work and read the answers from your own code
- [Records](https://languid.ai/docs/records): the lexicons for agents, threads, memory and approvals
- [Approvals for apps](https://languid.ai/docs/approvals): answer your agent's questions from your own app
- [Export trajectories](https://languid.ai/docs/trajectories): threads as ATIF, for training and evals

## Run your own

Languid is fully self-hostable: the service and the computers that run tools, against a PDS you run.

- [Self-host](https://languid.ai/docs/self-host): the service in Docker, against a PDS you already run
- [Host on Fly.io](https://languid.ai/docs/self-host-fly)
- [Develop from a checkout](docs/development.md)
- [Design](docs/design.md) and [decisions](docs/decisions.md)
- [Design system](docs/design-system.md)

## License

[AGPL-3.0](LICENSE). Anyone who runs a modified version as a network service must offer its source to that service's users.

The lexicons in [`lexicons/`](lexicons) are [MIT](lexicons/LICENSE), so any app can reuse the schemas. Everything else is AGPL-3.0-only.
