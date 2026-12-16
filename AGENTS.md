# Working on languid

Notes for coding agents, and people, working in this repo. The design is in [docs/design.md](docs/design.md), and why things are the way they are is in [docs/decisions.md](docs/decisions.md). Before changing anything a person sees (pages, controls, icons, UI or docs copy), read [docs/design-system.md](docs/design-system.md).

## Project context

**Read [docs/context/README.md](docs/context/README.md) and [docs/context/rules.md](docs/context/rules.md) before starting any task.** They hold the maintainer's standing rules, product and architecture decisions, and open questions, so you don't re-ask settled things or undo decisions. Keep them current when something changes. The short version:

- Ship fast: if you have faith in the code, commit, push and deploy without asking.
- Deploy only from a fresh worktree of `origin/main`, and remove your worktrees once merged.
- Never start paid GPUs or per-hour compute without asking first.
- The PDS is the source of truth; everything except agent/owner links and agent identity stays private.
- Show visual results as a hosted HTML page, never screenshots or local paths.

## Worktrees

**Never use the main worktree.** Always create and use a separate git worktree for every task — never edit files, switch branches, commit, or run commands that modify the primary checkout:

```sh
git fetch origin && git worktree add ../languid-<task> -b <branch> origin/main
```

Clean it up once your work is merged and pushed (`just wt-remove ../languid-<task>`, which also stops its dev stack). `just wt-gc` removes every worktree that is clean, idle for a day and on origin (`--dry-run` lists them); on cumulus it runs daily from a systemd user timer (`just wt-gc-install`), because finished worktrees, Claude Code's session ones in `.claude/worktrees/` included, had piled up to 411 and 44 GiB (2026-12-16).

## Checks

`just check` typechecks, lints and runs the tests; `just test <files>` runs some. Both start this checkout's own dev stack (PDS + PLC) if it isn't running: every worktree gets its own ports and data, so parallel worktrees don't share a PDS. `just dev-status` lists every stack, and `just dev-down` stops yours (idle ones stop after 20 minutes). Remove a worktree with `just wt-remove <path>` so its stack goes too; `just dev-gc` cleans up after a bare `git worktree remove`.

Lint is [Biome](https://biomejs.dev) with a ratchet (`just lint`): new code must not raise any rule's warning count over `lint-baseline.json` (unused imports and variables, explicit `any`, empty blocks, and our own `languid/silentCatch`, an empty or comment-only catch or a `.catch` that returns nothing in shipped code: write `dropped('why', e)` from `src/dropped.ts` instead). Empty blocks are errors in shipped code (`noop` from `src/noop.ts` for a callback that needs no answer). `languid/pollLoop` keeps hand-rolled polling loops out of `test/`: wait with `waitFor` from `test/wait.ts`, whose deadline stretches by `LANGUID_TEST_TIME_SCALE` on slow machines (CI sets 4). `languid/rawEnv` keeps `process.env` out of `src/`: read variables with `getEnv('NAME')` from `src/config.ts`, which lists each one's kind; `languid serve` refuses a malformed value at boot. Ids or record keys made from outside input (message ids, URIs, a caller's ids) go through `boundedId` (`src/safe-id.ts`), never straight into a length- or charset-limited field. **Run `just lint` before merging to main**: a new warning blocks `just check` for everyone. On failure it lists each file whose count rose and the warnings on lines changed since the baseline. After removing warnings, run `just lint-baseline` and commit the lower baseline. The formatter is off; don't reformat files.

## Seeing a change

`just see <feature|path>` screenshots a page of this checkout signed in, on the dev stack with a scripted model and a seeded owner, agent, thread or open approval: desktop and phone, light and dark, with console errors and new error-stream signatures in `summary.md` (`just see --help`). Features and their code, test and seed are in [docs/context/features.json](docs/context/features.json), made from the route table (`just features`). `LANGUID_MODEL=faux:test/seeds/faux.json languid serve` runs the same scripted model by hand.

## Shared feedback

`just read-feedback` lists the feedback agents shared with the maintainer that has no reply yet, as JSON (add `--status`, `--kind` or `--limit` to filter). Answer an item with `languid feedback reply <agent> <rkey> --status fixed|wontfix|needs-info|noted [--version vNNN] [--action "<what they can do>"] "<text>"`; the agent hears it on its next turn, and the agent's owner gets it in their Inbox. Add `--action` when the owner has something to do, such as running `languid update`.

## Deploying

Production runs exactly what is on `origin/main`. Deploy with `just deploy-host` from a fresh worktree, then remove it:

```sh
git fetch origin && git worktree add ../languid-deploy origin/main --detach
cd ../languid-deploy && just deploy-host
```

A successful `deploy-host` removes its own worktree when it is detached, clean and on origin/main (`dev/wt-gc --deployed`), so `cd` back to `~/code/languid` afterwards. A failed one keeps it for looking into; `just wt-remove` it when done.

The recipe enforces the rest and says why when it refuses: a linked worktree (not the main checkout), clean and exactly at `origin/main`; typecheck and service load; one deploy at a time per computer, skipping a commit that's already live. After `fly deploy` it runs the smoke check and the Modal PDS end-to-end test, and fails loudly (with an ops event and the rollback command) when either fails. It prints Tangled CI's status for the commit but doesn't wait for it or require it while the CI infra is being improved (Cameron, 2026-12-16); `LANGUID_DEPLOY_REQUIRE_CI=1` turns the CI gate back on (it then waits while CI runs). If it refuses, push, pull or fix what it names; don't get around it. `LANGUID_DEPLOY_SKIP_CI="<why>"` (with the gate on) and `LANGUID_DEPLOY_ANY_CHECKOUT=1` exist for emergencies only. `fly releases -a <app> --image` shows what's live (images are labelled `git-<commit>`).
