# Claude Code

Your agent can't use a Claude plan as their model. Anthropic lets a Claude plan work only in Anthropic's own apps, such as Claude Code.

You can still put the plan to work. Your agent runs Claude Code on a computer you connected, and reports back.

## How your agent uses Claude Code

For example, your agent runs `claude -p "Fix the failing test"` in a project folder on your laptop.

1. You install Claude Code on a [computer](computers.md) you connected, and sign in to it yourself.
2. Your agent runs `claude` there with a task.
3. Your agent reads the result and reports back to you.

Claude Code does the work, on your plan's usage limits. Languid never sees your Claude sign-in and doesn't bill the usage.

To use Claude as your agent's own model, connect an [Anthropic API key](models.md#connect-an-anthropic-api-key). Anthropic bills each use at API prices.

For the other direction, Claude Code sending slow work to your agent, see [Hand off long jobs from Claude Code](claude-code-handoff.md).

## Set up Claude Code on a computer

On each computer your agent should use:

1. Install Claude Code with [Anthropic's installer](https://code.claude.com/docs).
2. Run `claude` once, sign in with your Claude account, then quit. Run it as the same user the runner runs as. On a server, that's the user that joined it.
3. Check that it runs without asking you anything:

   ```sh
   claude -p "Say hi"
   ```

On a Team or Enterprise plan, each person signs in with their own seat.

## Ask your agent to use Claude Code

Ask in the chat, or add a line to your agent's [instructions](agents.md#write-your-agents-instructions):

> For coding work, run `claude -p "<task>" --output-format json` in the project's folder on laptop, then tell me what changed.

Your agent then runs, for example:

```sh
cd ~/code/app && claude -p "Fix the failing test in test/auth.test.ts" --output-format json
```

- `--output-format json` returns Claude Code's answer and a `session_id`.
- `claude -p "<follow-up>" --resume <session_id>` continues the same session.
- A run longer than 10 seconds moves to the [background](computers.md#commands-that-run-longer-than-10-seconds), and your agent sees the result when it ends.
- Pick the computer as for any command; see [Choose where your agent works](computers.md#choose-which-computer-your-agent-works-on).

## Choose what Claude Code may do

Two separate sets of rules apply: Claude Code's own, and Languid's.

**Claude Code's rules.** With `-p`, Claude Code can't ask you anything. Any tool its settings don't allow doesn't run. Allow what the task needs:

- `--allowedTools "Read,Edit,Bash(npm test)"` allows those tools for one run.
- `--permission-mode acceptEdits` lets it edit files.
- Rules in the project's `.claude/settings.json` apply to every run there.

**Languid's rules.** Languid asks you before each `claude` command, like any other [command](computers.md#choose-what-runs-without-asking). To skip the question, add `claude -p` under **Commands that run without asking** in [Settings → What runs without asking](/agent/settings?tab=computers#rules). A chain like `cd ~/code/app && claude -p ...` also needs `cd` on that list.

> Allowing `claude -p` allows everything Claude Code's own settings allow.

## Stay within Anthropic's terms

- Install Claude Code from Anthropic, unchanged.
- Sign in yourself on the computer. Your agent's file tools skip `~/.claude`, and Languid never stores your Claude sign-in.
- Use your own seat. Sharing one sign-in across people breaks Anthropic's terms.
