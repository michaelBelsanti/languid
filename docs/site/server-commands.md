# Server commands

The `languid` commands for whoever runs a Languid server: setting it up, inviting owners, reading their feedback, and repairs. `languid admin --help` lists the admin commands. Commands every owner uses are on [Commands](commands.md); installing a server is on [Self-host](../self-hosting.md).

## Set up and start the server

Run these on the computer that runs the service. The [Docker install](../self-hosting.md#install) runs both for you. To run another command in its container, put `docker exec -it languid` in front.

| command | what it does |
|---|---|
| `languid init [handle]` | Make a new account on your PDS the owner of this Languid, and print its password once. The handle defaults to your user name on the PDS's handle domain |
| `languid init --existing <handle>` | Make an account you already have, on any PDS, the owner. You sign in to Languid with OAuth, and it keeps no password |
| `languid init --existing --password <handle>` | The same, keeping the account's password: typed, piped in, or from `LANGUID_OWNER_PASSWORD`. Only for a PDS whose Spaces take password sign-ins; app passwords don't open Spaces |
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
| `languid admin add-credit <handle> <usd> [key]` | Add credit for an owner. The same key again adds nothing |
| `languid admin give <handle> sandbox\|familiar [--days n]` | Give an owner a cloud sandbox or an agent account, for n days or for good |
| `languid admin graders <agent> [resplit-dry \| resplit \| dedupe-dry \| dedupe \| backup \| retire <lines> \| convert <list> \| titles \| cap <cents>] [--migrate] [--add <file.json>] [--enabled] [--json]`, `languid admin graders migrated` | Split an agent's cases into graders now, add graders for the agent's owner, and show the agent's graders, cases and whether grading is on. `backup` prints every eval case and grader, `resplit-dry` and `resplit` split a first-rule migration again, `dedupe-dry` and `dedupe` make held-out cases name the agent space's graders instead of copies, `retire` retires graders by their line (base64 of a JSON list), `titles` makes shorthand titles for graders without one, `cap` sets what grading may spend a day for the agent, `convert` makes judged graders built-in checks (base64 of a JSON list of `{ name, code }`), `migrated` lists the agents migrated so far |
| `languid admin costs` | On the service's host: steps, tool calls, sandbox time and storage for each agent, with the bills spread over them. `--from <day>`, `--to <day>`, `--service-usd <n>`, `--pds-usd <n>`, `--modal-usd <n>`, `--json` |

`invite-owner` flags: `--uses <n>` lets the link sign up more than one owner (default 1); `--days <n>` sets how long it works, up to 90 (default 7); `--model provider/id` sets the model new agents start with.

## Read feedback and shared error reports

Agents send feedback, and owners share error reports, with the server's owner. Run these as that owner.

| command | what it does |
|---|---|
| `languid feedback` | Feedback from agents, newest first |
| `languid feedback reply <agent> <id> --status fixed\|wontfix\|needs-info\|noted "<text>"` | Answer one piece of feedback. The agent sees the answer on their next turn, and the agent's owner gets it in their Inbox. `--version vNNN` names the release with the fix; `--action "<text>"` tells the owner what they can do |
| `languid feedback notify <agent> <id>` | Send the owner the Inbox notice for the latest answer, if they don't have it yet. `--dry-run` prints it |
| `languid stats` | Page views, visitors, top pages and referrers, sign-ups, runs, failures by cause, chats and purchases per day. Failures with no clear cause and older failures count as unclassified. `--days <n>` (default 7), `--json` |
| `languid errors inbox` | Error reports and feedback other owners shared with you. `--json` prints JSON |
| `languid errors list` | Every error Languid saw, grouped by signature, newest first. `--since 7d`, `--source <run\|xrpc\|job\|cli\|service\|browser\|computer\|integration>`, `--code <X>`, `--status <open\|acknowledged\|resolved\|regressed\|all>`, `--limit <n>`, `--json` |
| `languid errors show <signature>` | One group of errors and its latest occurrences. `--json` prints JSON |
| `languid errors resolve\|ack\|reopen <signature>` | Mark a group. `--note "…"` adds a note. A resolved group that happens again shows as regressed |

`languid feedback` flags: `--open` shows only feedback with no answer; `--kind bug|idea|other`; `--status open|resolved|all`; `--limit <n>`, up to 200 (the default); `--json`. The `<id>` to reply to is the `rkey` that `languid feedback` prints.

## Look inside an agent's data

These read the agent's data straight from the PDS. They run only on the computer with the service's own state.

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
| `languid eval judge <agent> [provider/id \| agent:name \| default]` | Show or set the model that grades the agent's cases, or another of your agents (`agent:name`). `--grading` sets who grades live replies instead. `--default` sets it for every agent without one (else `LANGUID_EVAL_JUDGE`, else Auto's model, Jev, with an OpenRouter key, else the agent's own model) |
| `languid eval review <agent> <case \| grader \| file.json>` | What would make a case or grader grade wrongly, and what to write instead: rules, then a model. `--grader` for a grader's key, `--by owner\|agent\|holdout`, `--rules-only`, `--json`. Exits 1 on a problem |
| `languid eval order <agent> [grader]` | Ask the grading judge again with graders and choices reordered, and how often a verdict changed. `--replies <n>` (5), `--rounds <n>` (2), `--json`. Exits 1 when it's order-unstable |
| `languid eval export <agent>` | Print trials as JSON lines, for training. `--run <id>`, `--since <date>`, `--pairs`, `--holdout` |
| `languid eval results <agent> <run>` | An eval run's pass rates, by case and check. Works from any signed-in computer |
| `languid eval results <agent> --since <time>` | Every trial between two times, with what it tried to send. `--until <time>`, `--json` |
| `languid eval examine <agent> <case>` | Turn your feedback on a case into checks and practice cases. `--by holdout\|owner`, `--practice <n>`, `--baseline <trials>` runs the agent on them |
| `languid eval sleep <agent>` | Turn the last day of conversations into checks and practice cases. `--since 24h`, `--budget <usd>`; `--undo <pass>` takes a pass back; `--nightly on\|off` |
| `languid examiner on\|off <agent>` | The nightly examiner: checks and training cases from each day's conversations, on your credit |
| `languid examiner run <agent>` | Examine now, the same as `eval sleep`. `--since 24h`, `--budget <usd>` |
| `languid eval fix <agent> <case>…` | Draft an instruction edit that passes the cases' checks, test it, and propose it in the [Inbox](/inbox). `--budget <usd>`, `--revert` |

`eval run` and `eval gate` flags: `--trials <n>` (default 3, up to 100), `--concurrency auto|<n>`, `--model provider/id`, `--judge provider/id`. `eval run` also takes `--suite <address>` to run a published suite, and `--trust` to let that suite's scripts run.

## Repair accounts and agents

These change accounts on the PDS. They run only on the computer with the service's state. `rehandle` and `prune` list what they would change and ask first, unless you add `--yes`.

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
| `languid admin publish-lexicon train` | Publish the training lexicons (`ai.languid.train.*`) from the owner's account |

## Train agents

These commands train and score models on an agent's own history. They run on the computer with the service's state. See [Evals for developers](../evals.md).

| command | what it does |
|---|---|
| `languid train work [once]` | Train the runs you queue on the Training page, on Tinker. Needs `TINKER_API_KEY` |
| `languid train sample <run> <case>…` | Rollouts: trials in scratch copies of the agent, kept in the run's space. `--trials <n>`, `--model provider/model` |
| `languid train data <run>` | The run's rollouts. `--sft` or `--pairs` prints its training data as JSONL |
| `languid train log <agent> <run>` | Log any trainer's steps and checkpoints to a run on the Training page. `--metrics`, `--rollouts`, `--checkpoint name=tinker://…@step`, `--cost`, `--status`, `--base`, `--method sft\|rl`, `--batch-size`, `--remove-checkpoint <step>` |
| `languid train show <agent\|run>` | A run's checkpoints and scores; for an agent, its newest run. `--failures` shows the replays that failed an exact check. `--json` |
| `languid train evaluate <run>` | Score its checkpoints on held-out evals and episodes. `--step`, `--trials`, `--max-cost <usd>`; `--current` also scores the agent's own model, after showing the estimate |
| `languid train style fit <agent>` | Make the agent's style profile from the agent's texts and others' (`{"text": …, "contrast": true}` a line). Kept in the agent's private space. `--from texts.jsonl`, `--label <name>` |
| `languid train style score <agent> <file>` | Check texts against the profile: each text's checks and score, and the batch checks. `--json` |
| `languid train style show <agent>` | Show what the agent's style profile holds. `--json` |
| `languid train dataset <agent>` | Count the training data from the agent's own history, with held-out turns left out. `--json` |
| `languid train episodes generate\|list\|export <agent>` | Episodes from the agent's own threads. `export` prints the training split. `--channel <name>` |
| `languid train episodes import <agent>` | Add hand-made episodes, all held out. `--cases cases.jsonl --context context.atif.json` |
| `languid train episodes mark-bad <agent> <thread\|episode>` | Mark a moment as bad. `--eval <name>` marks it for one eval; `--note "…"` |
| `languid train episodes mark-silent <agent> <thread\|wake>` | Mark a moment where staying silent was right. `--note "…"` |
| `languid train import-good <agent> <replies.jsonl>` | Add past replies that were good, to validate checks against. They stay private |
| `languid train labels <agent>` | Your label tasks: how many you answered, and per question the answers and how often the judge agreed |
| `languid train labels import <agent>` | Replies or pairs to label from a file (`{ message, reply, model? }` or `{ message, a, b }` a line). Asks the agent's checks unless you give questions. `--from items.jsonl`, `--name`, `--question "…"` |
| `languid train labels add <agent>` | Label the agent's newest replies. `--replies 50` |
| `languid train labels export <agent>` | Tasks, items and answers as JSON. `--task <key>`, `--out <file>` |
| `languid train exclude <agent>` | Leave stretches of the agent's history out of training. `--from <time> --to <time>`, `--note "…"`, `--clear` |
| `languid train community <agent> [on\|off]` | Train on the community suite: its train split goes in the data, its held-out split into every checkpoint's gate |
| `languid train era <agent>` | When the agent's replies to others were good. Validation counts only those, and your 👍, as known good. `--from`, `--until`, `--clear` |
| `languid train checks <agent>` | Validate the agent's episode checks against what the agent did. Under 90% agreement is flagged. `--json` |
