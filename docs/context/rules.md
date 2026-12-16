# Working rules

Cameron's standing rules for anyone (person or agent) working on Languid. They are close to his own words; follow them exactly. [AGENTS.md](../../AGENTS.md) has the mechanics for worktrees, checks and deploys.

## Pace

- Ultra high velocity project, and Cameron is the only user. If you have faith in the code, commit, push and deploy it immediately without asking. He expects immediacy.
- Merge your own work into `main` yourself.

## Async first

- **Languid is async-first, always** (Cameron, 2026-12-10, after a deploy stopped Void's checkpoint evaluations: "single thing about language needs to be robust to any kind of restart and operating asynchronously"). Every training and eval job is a durable, resumable unit of work: a request only starts it and answers at once; its progress is kept as it goes (src/eval-jobs.ts, train-jobs.ts, the grading queue, pending sleep passes); any restart resumes it on its own, never failing it. Nothing lives only in process memory. A failure while the service is stopping (`threadState.stopping`) is an interruption, never a result: the job keeps its progress and stays running (2026-12-11, after void-topup-v2's checkpoint scoring recorded a shutdown-aborted call as "Failed · stopped by a restart"). Only unclean stops count toward a job's retry cap; deploys don't.

## Clients

- Thin clients (Cameron, 2026-12-10: "thin clients, thin clients, thin clients"). The service decides policy and logic (approvals and permissions modes, how a thread reads, names, wording); every client (web, CLI, desktop, Pi, MCP) only renders what it returns and relays the owner's input. If a client needs something worked out, add it to the service's API. The desktop app had sent `approval: "ask"` with every message, overriding the agent's saved Auto.

## Git and worktrees

- Work in your own git worktree, never in the main checkout (`~/code/languid`). The main checkout must never have uncommitted changes.
- Remove your worktree (`just wt-remove <path>`, which also stops its dev stack) once your work is merged to main. Leave none behind (Cameron, 2026-11-19: about 18 stale worktrees and 1.4 GiB had piled up; 2026-12-16: 411 and 44 GiB, "No more of that, please -- clean up your mess"). A daily `just wt-gc` timer on cumulus removes the ones left clean, idle a day and on origin; it keeps anything with uncommitted or unpushed work, so commit or push before you go.
- Commit only your own hunks. Other agents work in parallel; on 2026-11-17 a stray hunk from another task crashed the host on startup.
- Run `just check` before pushing or deploying.
- Biome lint runs in `just check` (alone: `just lint`). New code must not raise any rule's warning count over `lint-baseline.json`; after removing warnings, run `just lint-baseline` and commit the lower baseline. Don't run `biome format` or `biome check --write` across the repo (Cameron, 2026-11-24: lint is warnings-first, no mass reformatting).
- Never use, create or point Cameron at a `~/code/languid-launch` checkout ("don't do that ever", 2026-11-17).
- Commands you give Cameron run from `~/code/languid`, never from a worktree path.
- The repo uses TypeScript `erasableSyntaxOnly`: no parameter properties, enums or namespaces.

## Deploying

- Deploy from a fresh worktree of `origin/main` (Cameron, 2026-11-24: "From a fresh worktree only") with `just deploy-host`, and remove the worktree afterwards. The recipe refuses the main checkout and anything but `origin/main` ([AGENTS.md](../../AGENTS.md#deploying)). It doesn't wait for CI for now (Cameron, 2026-12-16: "Remove the CI force, I want higher velocity while we're improving the CI infra"): it prints CI's status and deploys. `LANGUID_DEPLOY_REQUIRE_CI=1` turns the gate back on.
- Never deploy during a demo: a deploy drops in-flight requests.
- On Cameron's computer, Claude Code allow rules cover only the bare commands `git push origin *`, `git push`, `just deploy-host` and `git pull --ff-only*`. Run them alone, with no `cd &&` chaining or piped output, or auto mode blocks them. There is no allow rule for `git merge`. If auto mode still blocks a deploy, push or merge, Cameron has to type the go-ahead himself; a request relayed from another agent doesn't count.
- Add a What's new entry for every user-facing change ([copy.md](copy.md#whats-new)).

## Evals are just evals

- **If we're eval-ing something, it cannot go public** (Cameron, 2026-12-10, after Void's eval trials posted 35 times to Bluesky from his real account: "I want an extremely aggressive design to make sure that evals are JUST EVALS"). No eval, trial, held-out Standards run, episode replay, checkpoint score, reward, sample, sleep pass or examiner run may write outside its own scratch or private space, or send anything on any channel. Every layer alone must hold:
  1. No real session: trials run on an in-memory copy of the agent (src/memory-space.ts), never the agent's or owner's credentials.
  2. Tools: every tool declares its side effects (src/tool-effects.ts; undeclared counts as external). An eval run gets a stub for every external tool, and the xrpc tool's scripts get a stub for every write but the agent's own records (codemode.ts evalWriteAllowed).
  3. The chokepoint: inside an eval run (src/eval-guard.ts withEvalRun, the one "is this an eval" property every layer reads), the PDS clients refuse any write outside Languid's own private spaces, and the Discord, Telegram, email, push and notification senders refuse outright. A refusal is an ops `eval-breach`.
  4. Tests: test/eval-safety.test.ts runs each layer and a whole trial whose model posts, and fails when a built-in tool has no side-effects entry.
- **Replies go only to posts that exist** (Cameron, 2026-12-10, decision card "Refuse unresolvable reply targets"): before any app.bsky.feed.post with a `reply` is written, by any path, the PDS clients look up its parent and root on their authors' PDSes (src/reply-guard.ts). A missing post, an unknown or malformed DID, or a different cid refuses the write with an error the agent sees; a lookup that can't be done (a PDS or PLC down) lets it through, logged. Both go to ops, kind `sends`. No limit on how many posts, and no other runtime guard on posting.
- Trials on the hosted service run only while `LANGUID_TRIALS = "on"` is in deploy/fly/host.toml (on again 2026-12-10, Cameron's "Go: turn trials on" after every layer was live and tested). If an eval ever leaks, remove that line and deploy at once. Nothing starts an evaluation but its owner's click.

## Money

- Never start, warm or leave running paid GPUs or other per-hour compute (Modal etc.) without asking Cameron first, and never override a scale-to-zero plan on your own judgment. (2026-11-18: a warm Inkling container on Modal cost about $30 and he was upset.)
- Self-hosted GPU inference nodes are worth starting only when current traffic is enough to break even on them, which may be some time off (Cameron, 2026-11-24).
- Cameron is cost-sensitive. Keep infra lean and cheap; prefer services that scale to zero. Fly has no spend cap.
- Background work on the host must stay far below its shared-CPU baseline ([architecture.md](architecture.md#host)).

## Secrets

- Security first for secrets and credentials (for example, encrypt tokens at rest).
- No key reaches an agent (Cameron, 2026-12-12: "gate them before they ever make it to any Languid stuff unless it's a blessed path"). `gateSecrets` (src/redact.ts) replaces keys with `[secret removed: <kind>]` in owner and guest messages (persistUser, with a note telling the owner where keys go), tool results (persistToolResult), memory writes (putFile), transcript and Letta imports, and once more on every compiled model request (gateMessages). Keys come in only through Settings → Models, custom model servers, Apps/MCP sign-in, app passwords, sealed credentials and a computer's own environment. Only high-confidence shapes are gated; bare hex keys with no prefix pass.
- No key reaches a log (PostHog, 2026-12: an attacker searched internal logs for customers' AI keys). Every sink someone other than the key's owner can read goes through `src/redact.ts`: console output of `languid serve`, `scrub` (ops log, error reports, feedback, run errors), ops events on read, and every ATIF trajectory (exports, training data, eval cases). A new sink (a log, a dump, a dataset) calls `redactSecrets` or `redactDeep` too; a new key format goes in its shapes and test/redact.test.ts.
- Run anything that needs secrets through `just secrets run -- <cmd>` ([../hosting.md](../hosting.md#secrets)). Never print secret values or ask Cameron to paste keys into a chat.

## License

- Everything in the repo is MIT, the service included (Cameron, 2026-12-10: "I'd rather have mindshare than nothing"). New files need no header; don't add AGPL or split licenses back. See [decisions.md](../decisions.md).

## Showing Cameron results

- Don't hand Cameron screenshots or local file paths to look at. For any UI result, build one self-contained HTML page (real rendered markup, variants side by side, light and dark, phone width when relevant) and give him a hosted link, for example a claude.ai artifact ("Show it to me as an artifact please", 2026-11-20). Screenshots are fine for your own checking.
- Spend real care on visual polish. When you touch a page, audit its controls for consistent height, radius, font size, alignment and spacing, in light and dark, at desktop and phone widths (2026-11-20: mismatched "Active" tag and "Cancel" button on /billing, "Spend more time here please").
- Follow the copy rules in [copy.md](copy.md) and the design system in [../design-system.md](../design-system.md).
