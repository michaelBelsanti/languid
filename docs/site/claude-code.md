# Claude Code

Let your agent hand work to Claude Code on one of your computers, on your own Claude plan.

Anthropic lets other apps use Claude only with an [API key](models.md#anthropic-api-key). Claude Code itself runs on your Claude plan, so your agent runs Claude Code on a [computer](computers.md) you connected. Your plan's usage limits apply, and Languid never sees your Claude sign-in or bills the usage.

## Set it up

On each computer your agent should use:

1. Install Claude Code with [Anthropic's installer](https://code.claude.com/docs).
2. Run `claude` once, sign in with your Claude account, then quit. Sign in as the same user the runner runs as. On a server, that's the user that joined it.
3. Check it works without a prompt:

```sh
claude -p "Say hi"
```

On a Team or Enterprise plan, each person signs in with their own seat.

## Ask your agent

Ask in the chat, or add a line to your agent's [instructions](agents.md#instructions):

> For coding work, run `claude -p "<task>" --output-format json` in the project's folder on laptop, then tell me what changed.

Your agent then runs, for example:

```sh
cd ~/code/app && claude -p "Fix the failing test in test/auth.test.ts" --output-format json
```

- `--output-format json` returns Claude Code's answer and a `session_id`.
- `claude -p "<follow-up>" --resume <session_id>` continues the same session.
- A run longer than 10 seconds moves to the [background](computers.md#long-running-commands), and your agent sees the result when it ends.
- Pick the computer as for any command; see [Choose where your agent works](computers.md#choose-where-your-agent-works).

## Permissions

With `-p`, Claude Code can't ask you anything, so it refuses any tool not allowed in Claude Code's settings. Give it what the task needs:

- `--allowedTools "Read,Edit,Bash(npm test)"` allows those tools for one run.
- `--permission-mode acceptEdits` lets it edit files.
- Rules in the project's `.claude/settings.json` apply to every run there.

Languid asks you before each `claude` command, like any other [command](computers.md#what-runs-without-asking). To skip the question, add `claude -p` under **Commands that run without asking** in [Settings → What runs without asking](/agent/settings?tab=computers#rules). A chain like `cd ~/code/app && claude -p ...` also needs `cd` on that list.

> Allowing `claude -p` allows everything Claude Code's own settings allow.

## Keep it within Anthropic's terms

- Install Claude Code from Anthropic, unchanged.
- Sign in yourself on the computer. Your agent's file tools skip `~/.claude`, and Languid never stores your Claude sign-in.
- Use your own seat. Sharing one sign-in across people breaks Anthropic's terms.
