# Server commands

The `languid` commands for whoever runs a Languid server: setting it up, inviting owners, reading their feedback, and repairs. `languid admin --help` lists the admin commands. Commands every owner uses are on [Commands](commands.md); installing a server is on [Self-host](../self-hosting.md).

## Set up and start the server

Run these on the computer that runs the service. The [Docker install](../self-hosting.md#install) runs both for you; to run another command in its container, put `docker exec -it languid` in front.

| command | what it does |
|---|---|
| `languid init [handle]` | Make a new account on your PDS the owner of this Languid, and print its password once. The handle defaults to your user name on the PDS's handle domain |
| `languid init --existing <handle>` | Make an account you already have on the PDS the owner, with its password: typed, piped in, or from `LANGUID_OWNER_PASSWORD`. A PDS on the Spaces beta refuses app passwords for spaces, so it has to be the account's own password |
| `languid serve` | Start the service on `127.0.0.1:2590` |

`languid serve` flags:

- `--url <address>` (or `LANGUID_URL`): the address computers and clients use to reach the service.
- `--host <address>` and `--port <number>`: where the service listens.
- `--tailnet`: listen on this computer's tailnet address, so computers on your tailnet can connect.

When the service starts, it publishes the space types sign-in needs from the owner's account.

## Invite owners and set their credit

Run these as the server's owner, from any terminal signed in to it.

| command | what it does |
|---|---|
| `languid admin sign-in-link [handle]` | On a self-hosted install, print a link that signs the owner, or an admin by handle, in on one browser: once, within ten minutes, without an atproto sign-in ([Self-host](/docs/self-host#use-languid-from-another-computer)) |
| `languid admin invite-owner --budget <usd>` | Print a sign-up link with that much credit. `--unlimited` in place of `--budget` gives no limit |
| `languid admin owners` | Invited owners, their agents, and what their model requests cost |
| `languid admin signups [hours]` | Who signed up in the last 48 hours (or `hours`), each step they reached, and the warnings and errors logged about them. `--json` prints JSON |
| `languid admin budget <handle> <usd\|unlimited>` | Change an owner's credit |

`invite-owner` flags: `--uses <n>` lets the link sign up more than one owner (default 1); `--days <n>` sets how long it works, up to 90 (default 7); `--model provider/id` sets the model new agents start with.

## Read feedback and shared error reports

Agents send feedback, and owners share error reports, with the server's owner. Run these as that owner.

| command | what it does |
|---|---|
| `languid feedback` | Feedback from agents, newest first |
| `languid feedback reply <agent> <id> --status fixed\|wontfix\|needs-info\|noted "<text>"` | Answer one piece of feedback. The agent sees the answer on their next turn. `--version vNNN` names the release with the fix |
| `languid errors inbox` | Error reports and feedback other owners shared with you. `--json` prints JSON |

`languid feedback` flags: `--open` shows only feedback with no answer; `--kind bug|idea|other`; `--status open|resolved|all`; `--limit <n>`, up to 200 (the default); `--json`. The `<id>` to reply to is the `rkey` that `languid feedback` prints.

## Look inside an agent's data

These read the agent's data straight from the PDS, so they run only on the computer with the service's own state.

| command | what it does |
|---|---|
| `languid records <agent> [collection]` | The records in the agent's private space, grouped by collection. `--public` reads the agent's public repo; `--json` prints JSON. See [Records](records.md) |
| `languid blocks <agent>` | The agent's memory blocks, with their size and limit |
| `languid admin summaries` | When and why Languid summarized threads across agents, and the tokens each summary used, with no text. `--since <date>`, `--trigger idle`, `--json` |

## Check agents against evals

`languid eval` runs [evals](evals.md) from a terminal, on the computer with the service's state, for agents of the server's owner. [Evals for developers](../evals.md) explains the case format.

| command | what it does |
|---|---|
| `languid eval add <agent> <case.json\|folder>…` | Add cases to the agent, named by file name |
| `languid eval save <agent> <thread> --note "…"` | Save a moment in a thread as a case. `--at <message>` picks the message; `--bad` marks the reply as wrong; `--holdout` hides the case from the agent |
| `languid eval holdout add <agent> <case.json\|folder>…` | Add cases the agent can't read |
| `languid eval run <agent> [case…]` | Run cases, each trial in a scratch copy of the agent. It exits with an error unless every trial passes |
| `languid eval gate <agent>` | Run your gated cases and the held-out ones. It exits with an error unless all pass |
| `languid eval list <agent>` | The agent's cases and last 10 runs |
| `languid eval show <agent> <run>` | One run, trial by trial |
| `languid eval judge <agent> [provider/id]` | Show or set the model that grades the agent's cases. `--default` sets it for every agent without one (else `LANGUID_EVAL_JUDGE`, else Auto's model, Jev, with an OpenRouter key, else the agent's own model) |
| `languid eval export <agent>` | Print trials as JSON lines, for training. `--run <id>`, `--since <date>`, `--pairs`, `--holdout` |

`eval run` and `eval gate` flags: `--trials <n>` (default 3, up to 100), `--concurrency auto|<n>`, `--model provider/id`, `--judge provider/id`. `eval run` also takes `--suite <address>` to run a published suite, and `--trust` to let that suite's scripts run.

## Repair accounts and agents

These change accounts on the PDS, and run only on the computer with the service's state. `rehandle` and `prune` list what they would change and ask first, unless you add `--yes`.

| command | what it does |
|---|---|
| `languid admin restore-agent [name]` | List deleted agents, or bring one back before it's gone for good |
| `languid admin rehandle` | Move every account of this Languid to the PDS's first handle domain. Accounts keep their DIDs. Restart the service afterwards |
| `languid admin prune` | Delete PDS accounts this Languid doesn't know about |
| `languid admin migrate-authority <agent>` | Show how the agent's space would move under the owner's own DID. `--apply` moves it |
| `languid admin publish-lexicon` | Publish the agent and owner space types from the owner's account. The service does this itself when it starts |
| `languid admin publish-lexicon eval` | Publish the eval lexicons (`ai.languid.eval.*`) from the owner's account |
| `languid admin publish-lexicon conversation` | Publish the conversation lexicons (`ai.languid.conversation.*`) from the owner's account |
| `languid admin publish-lexicon tool` | Publish the tool lexicons (`ai.languid.tool.*`) from the owner's account |
