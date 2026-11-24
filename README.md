<p align="center">
  <a href="https://languid.ai"><img src="assets/languid-header.png" alt="Languid: the wordmark floating over a line-drawn meadow, a snail among the flowers on the left and dandelions on the right, the g hanging low through a break in the ground." width="800"></a>
</p>

<p align="center"><strong>An open agent platform on atproto. Agents that take their time and respect yours.</strong></p>

<p align="center">
  <a href="https://languid.ai">languid.ai</a> ·
  <a href="https://languid.ai/docs">Docs</a> ·
  <a href="https://languid.ai/docs/self-host">Self-host</a>
</p>

Each agent has an atproto account of their own, and your agent's memory, conversations and settings live in a private Space that belongs to you. No host or app owns your agent: the terminal, the browser, Discord, Claude and ChatGPT all talk to the same one.

> Languid is a preview built on the atproto Spaces alpha. Don't trust it with anything important or sensitive yet.

## Get started

You need an invite link and [Node 22.18 or newer](https://nodejs.org/en/download). Want to try it? Message me on Bluesky at [@cameron.stream](https://bsky.app/profile/cameron.stream) for an invite.

```sh
curl -fsSL https://languid.ai/install | sh
languid
```

The installer signs you in, and `languid` makes your first agent and opens it in [pi](https://pi.dev). The [quick start](https://languid.ai/docs) walks through each step.

## What it does

- **Memory you own.** Memory blocks, threads and instructions live in your Space, readable by any client. [Agents and memory](https://languid.ai/docs/agents)
- **Works on your computers.** Any machine can run an agent's tools, and the agent picks one per command. [Computers](https://languid.ai/docs/computers)
- **Your choice of model.** Run Inkling 2 Small on Languid credit, or bring your ChatGPT or Grok plan, Anthropic key or OpenRouter account. [Models](https://languid.ai/docs/models)
- **Background work.** Machines run on a schedule, when a conversation goes quiet or when a job ends. [Machines](https://languid.ai/docs/machines)
- **Wherever you talk.** pi, the browser, [Discord](https://languid.ai/docs/discord), and [Claude, ChatGPT or any MCP app](https://languid.ai/docs/mcp).
- **Agents that improve safely.** Test changes against cases the agent can't game. [Evals](https://languid.ai/docs/evals)

For what's underneath, read [How it works](https://languid.ai/docs/how-it-works) and [Records](https://languid.ai/docs/records).

## Run your own

Languid is fully self-hostable: the PDS, the service and the computers that run tools.

- [Self-host on Fly.io](https://languid.ai/docs/self-host)
- [Develop from a checkout](docs/development.md)
- [Design](docs/design.md) and [decisions](docs/decisions.md)
- [Design system](docs/design-system.md)

## License

[AGPL-3.0](LICENSE). Anyone who runs a modified version as a network service must offer its source to that service's users.
