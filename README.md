<p align="center">
  <a href="https://languid.ai"><img src="assets/languid-header.png" alt="Languid: the wordmark floating over a rounded mound of meadow at night, a snail on the left, dandelions and ferns at both ends, fireflies and a full moon above, the g hanging low through a break in the ground." width="800"></a>
</p>

<h3 align="center">AI at a human pace.</h3>

<p align="center">An open agent platform. Your agent lives in your own account, remembers what you teach them, and works in the background.</p>

<p align="center">
  <a href="https://languid.ai">languid.ai</a> ·
  <a href="https://languid.ai/docs">Docs</a> ·
  <a href="https://tangled.org/cameron.stream/languid/blob/main/desktop/CHANGELOG.md">Desktop release notes</a> ·
  <a href="https://languid.ai/docs/self-host">Self-host</a> ·
  <a href="https://discord.gg/w9vX8B8Qs9">Discord</a> ·
  <a href="https://colibri.social/invite/did:plc:s3lu6wxefwrsqcz275qvrxc5/cgzs6Zz9oK">Colibri</a> ·
  <a href="LICENSE">MIT</a>
</p>

## Quick start

```sh
curl -fsSL https://languid.ai/install | sh
languid
```

The script puts Languid in `~/.languid/app` and the `languid` command in `~/.local/bin`, and running it again updates both. On Windows, run `irm https://languid.ai/install.ps1 | iex` in PowerShell.

`languid` signs you in with your Bluesky or other atproto account, makes your first agent and opens a chat. It needs [Node 22.18 or newer](https://nodejs.org/en/download). The [browser](https://languid.ai) works too, with nothing to install.

<img src="assets/languid-terminal.gif" alt="A terminal running languid run haiku-demo, which answers with a three-line haiku about snails." width="700">

## What you can do

- **[Keep every conversation](https://languid.ai/docs/trajectories).** Threads, memory and settings live in a private space in your own account. Export any thread as an ATIF trajectory.
- **[Program your agent's memory](https://languid.ai/docs/agents#memory-blocks).** Memory is text you can read, edit and script.
- **[Test your agent](https://languid.ai/docs/evals).** Corrections become evals you can run against any instruction or model change.
- **[Import your history](https://languid.ai/docs/import)** from ChatGPT, Claude Code, Codex, OpenCode and pi.
- **[Set permissions per app](https://languid.ai/docs/approvals).** Always, Ask or Never for each app and kind of data. Anything set to Ask waits in your Inbox.
- **[Use any model](https://languid.ai/docs/models).** Start on Inkling 2 Small with credit, or connect your ChatGPT, Grok, Claude or OpenRouter account.
- **[Work on your computers](https://languid.ai/docs/computers).** Connect any computer with one command, and hand coding work to [Claude Code](https://languid.ai/docs/claude-code).
- **[Run routines](https://languid.ai/docs/routines)** on a schedule, on a change or from a link.
- **Talk to one agent everywhere:** the browser, your [terminal](https://languid.ai/docs/terminal), [Zed and other ACP editors](https://languid.ai/docs/acp), [Discord](https://languid.ai/docs/discord), [Telegram](https://languid.ai/docs/telegram), [Colibri](https://languid.ai/docs/colibri), [Tangled](https://languid.ai/docs/tangled), and [Claude or ChatGPT over MCP](https://languid.ai/docs/mcp).

## Build on Languid

- [How it works](https://languid.ai/docs/how-it-works): the service, your account, and where each piece of data lives
- [Developer API](https://languid.ai/docs/developer-api): send your agent work and read the answers from your own code
- [Records](https://languid.ai/docs/records): the lexicons for agents, threads, memory and approvals
- [Evals for developers](docs/evals.md): case format, graders, runs and the training corpus

## Run your own

- [Self-host](https://languid.ai/docs/self-host): the Languid service in Docker, against a PDS you already run
- [Develop from a checkout](docs/development.md)
- [Design](docs/design.md), [decisions](docs/decisions.md) and the [design system](docs/design-system.md)

## License

[MIT](LICENSE)
