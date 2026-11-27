# Hand off long jobs from Claude Code

Connect Claude Code to your Languid agent, and Claude Code can send slow work to your agent: an audit across many repos, a research question, a long build. Claude Code goes on with the code in front of you. Your agent works on Languid's servers, so the job keeps going after you close Claude Code, and the thread shows up in your agent's [chat](agents.md#use-the-browser-chat) too.

The last section covers the other direction: your agent running Claude Code on one of your computers.

## Before you start

- A Languid agent. See [Quick start](quickstart.md).
- [Claude Code](https://code.claude.com/docs) on your computer.
- For jobs that run commands, such as reading repos: a [computer](computers.md) your agent can use. Pick one that stays on, such as a server, if the job should keep going after your laptop sleeps.

## Connect Claude Code to your agent

Add Languid as an MCP server:

```sh
claude mcp add --transport http languid https://languid.ai/mcp
```

In Claude Code, type `/mcp` and pick `languid`. In the Languid window that opens:

1. Sign in with your handle.
2. Check the client's name and the address it sends you back to.
3. Choose **Allow**, wait for **Connecting** to finish, and go back to Claude Code.

Claude Code can now reach your agents, and only yours. [Languid MCP](mcp.md) lists everything a connected client can do.

## Tell Claude Code what to hand off

Paste this into your project's `CLAUDE.md`, and change the agent's name and the kinds of work to fit:

```markdown
## Long jobs go to my Languid agent

Send slow work to my Languid agent, scout, with the languid `send_message` tool:
audits across many repos, research that needs many searches, and anything that
runs longer than a few minutes. Keep working on this project meanwhile.

- Leave out `thread` to start a new thread for each job.
- Give each job its own `client_message_id`.
- Send a job once. To follow it, use the MCP task or `get_reply` with the
  `message_id`. Never send the same job again.
```

Claude Code can also load the `languid-agents` skill, which covers finding your agents, sending messages, following replies and retrying safely. In Claude Code it runs as `/languid:languid-agents`.

## Send a long job and follow it

Ask Claude Code, for example:

> Send my Languid agent this job: check every repo under ~/code on my server for lockfiles more than a year old, and list them by repo. Then carry on with the failing test here.

Claude Code sends the message with `send_message`, and gets back an MCP task at once. Your agent starts on the job. Claude Code checks on the task with `tasks/get`:

| Task status | Meaning |
| --- | --- |
| `working` | Your agent is still on the job, or waiting for a free run. |
| `completed` | The task's result holds your agent's reply. |
| `cancelled` | The job was stopped before it finished. |

- To stop the job, Claude Code calls `tasks/cancel`.
- If Claude Code restarts, the reply is still in the thread. Claude Code can read it with `get_reply` and the `message_id`, or you can read it in the Languid chat.
- Sending the same `client_message_id` and text again returns the first message and starts nothing new, so a retry never runs the job twice.

[Languid MCP](mcp.md#send-a-message-and-read-the-reply) has every field of the reply, and the limits: 16,000 characters a message, and about 60 messages a minute.

## Allow the commands a job needs ahead of time

A job sent from Claude Code can't stop to ask you. A command on one of your computers that would ask you first doesn't run.

Before you hand off a job that runs commands, add the commands it needs under **Commands that run without asking**. For the lockfile audit above, that's commands such as `ls`, `find` and `git log`. See [Choose what runs without asking](computers.md#choose-what-runs-without-asking).

If a job stops on a command anyway, open the thread in the Languid chat and carry on there, where your agent can ask you.

## Let your agent run Claude Code

The other direction works too: your agent can run Claude Code on a computer you connected, on your own Claude plan. Your plan's usage limits apply, and Languid doesn't bill the usage.

Set it up once with [Claude Code](claude-code.md#set-up-claude-code-on-a-computer). Then ask in the chat, or add a line like this to your agent's [instructions](agents.md#write-your-agents-instructions):

> For coding work, run `claude -p "<task>" --output-format json` in the project's folder on laptop, then tell me what changed.

Your agent then runs, for example:

```sh
cd ~/code/app && claude -p "Fix the failing test in test/auth.test.ts" --output-format json
```

Languid asks you before each `claude` command, unless you allow `claude -p` ahead of time. [Choose what Claude Code may do](claude-code.md#choose-what-claude-code-may-do) covers both Languid's rules and Claude Code's own.
