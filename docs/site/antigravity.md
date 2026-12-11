# Antigravity

Your agent can't use an Antigravity plan as their model. Google lets an Antigravity sign-in work only in Google's own apps.

You can still put the plan to work. Your agent runs Google's Antigravity CLI, `agy`, on a computer you connected, and reports back.

## How your agent uses Antigravity

For example, your agent runs `agy -p "Fix the failing test"` in a project folder on your laptop.

1. You install `agy` on a [computer](computers.md) you connected, and sign in to it yourself.
2. Your agent runs `agy` there with a task.
3. Your agent reads the result and reports back to you.

Antigravity does the work, on your plan's limits. Languid never sees your Google sign-in and doesn't bill the usage.

To use Gemini as your agent's own model, connect a [Gemini API key or Vertex AI key](models.md#connect-a-gemini-or-vertex-ai-key).

## Set up Antigravity on a computer

On each computer your agent should use:

1. Install the Antigravity CLI with [Google's installer](https://antigravity.google/docs/getting-started):

   ```sh
   curl -fsSL https://antigravity.google/cli/install.sh | bash
   ```

   On Windows, in PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`.
2. Run `agy` once, sign in with your Google account, then quit. Run it as the same user the runner runs as. On a server, that's the user that joined it.
3. Check that it runs without asking you anything:

   ```sh
   agy -p "Say hi"
   ```

## Ask your agent to use Antigravity

Ask in the chat, or add a line to your agent's [instructions](agents.md#write-your-agents-instructions):

> For coding work, run `agy -p "<task>" --output-format json` in the project's folder on laptop, then tell me what changed.

Your agent then runs, for example:

```sh
cd ~/code/app && agy -p "Fix the failing test in test/auth.test.ts" --output-format json
```

- `--output-format json` returns the answer as `response`, with `status` and a `conversation_id`.
- `agy -p "<follow-up>" --conversation <conversation_id>` continues the same conversation.
- `--model <slug>` picks a model; `agy models` lists them.
- A run longer than 10 seconds moves to the [background](computers.md#commands-that-run-longer-than-10-seconds), and your agent sees the result when it ends.
- Pick the computer as for any command; see [Choose where your agent works](computers.md#choose-which-computer-your-agent-works-on).

## Choose what Antigravity may do

Two separate sets of rules apply: Antigravity's own, and Languid's.

**Antigravity's rules.** With `-p`, Antigravity can't ask you anything. A tool that needs your approval doesn't run, and the run still ends normally. Allow what the task needs:

- `--mode accept-edits` lets it edit files.
- Rules under `permissions.allow` in `~/.gemini/antigravity-cli/settings.json`, such as `"command(npm)"`, apply to every run.

**Languid's rules.** Languid asks you before each `agy` command, like any other [command](computers.md#choose-what-runs-without-asking). To skip the question, add `agy -p` under **Commands that run without asking** in [Settings → What runs without asking](/agent/settings?tab=computers#rules). A chain like `cd ~/code/app && agy -p ...` also needs `cd` on that list.

> Allowing `agy -p` allows everything Antigravity's own settings allow.

## Stay within Google's terms

- Install the Antigravity CLI from Google, unchanged.
- Sign in yourself on the computer. Your agent's file tools skip `~/.gemini`, and Languid never stores your Google sign-in.
- Use your own account. Sharing one sign-in across people breaks Google's terms.
