# Quick start

1. **Sign in.** At [languid.ai](/), type your handle, such as `alice.bsky.social`, and choose **Sign in**. No account? Choose **Create an account**.
2. **Connect a model**, if Languid asks. Choose **Buy credit**, or connect a ChatGPT or Grok plan, or an Anthropic, OpenRouter or Gemini key ([Models](models.md)).
3. **Make your agent.** Choose **Start**.
4. **Say hello.** Type in the box and press Enter.

## Chat from a terminal

```sh
@INSTALL@
languid
```

On Windows, follow [Windows](windows.md). More on [Terminal](terminal.md).

## Set up with a coding agent

Paste this into Claude Code, Codex or another coding agent:

```text
Set up Languid for me.
Install its CLI: @INSTALL@
Then run `languid login`, show me the link and code it prints, and wait while I approve them in my browser.
Languid's docs, for you: @SERVICE@/llms.txt
```

## Next

- [Agents and memory](agents.md)
- [Models](models.md)
- [Routines](routines.md)
- [Computers](computers.md)
- [Discord](discord.md) and [Telegram](telegram.md)

## If it doesn't work

| What you see | What to do |
| --- | --- |
| "Your account can't use Languid yet" | Your account's host doesn't support Spaces yet. Bluesky accounts work, as do atproto servers from release 0.4.600. |
| A forgotten password | For a `.languid.ai` handle, choose **Forgot password?** under the sign-in box. For any other account, reset it with your host. |
| `languid: command not found` | Open a new terminal. |
| `needs Node 22.18 or newer` | Install a newer [Node](https://nodejs.org/en/download), then run the install command again. |
