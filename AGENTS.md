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

Clean it up once your work is merged and pushed (`just wt-remove ../languid-<task>`, which also stops its dev stack).

## Checks

`just check` typechecks, lints and runs the tests; `just test <files>` runs some. Both start this checkout's own dev stack (PDS + PLC) if it isn't running: every worktree gets its own ports and data, so parallel worktrees don't share a PDS. `just dev-status` lists every stack, and `just dev-down` stops yours (idle ones stop after 20 minutes). Remove a worktree with `just wt-remove <path>` so its stack goes too; `just dev-gc` cleans up after a bare `git worktree remove`.

Lint is [Biome](https://biomejs.dev) with a ratchet (`just lint`): new code must not raise any rule's warning count over `lint-baseline.json` (unused imports and variables, explicit `any`, empty blocks, and our own `languid/silentCatch`: a `.catch` that returns only `undefined` or `null` in shipped code). Ids or record keys made from outside input (message ids, URIs, a caller's ids) go through `boundedId` (`src/safe-id.ts`), never straight into a length- or charset-limited field. **Run `just lint` before merging to main**: a new warning blocks `just check` for everyone. On failure it lists each file whose count rose and the warnings on lines changed since the baseline. After removing warnings, run `just lint-baseline` and commit the lower baseline. The formatter is off; don't reformat files.

## Shared feedback

`just read-feedback` lists the feedback agents shared with the maintainer that has no reply yet, as JSON (add `--status`, `--kind` or `--limit` to filter). Answer an item with `languid feedback reply <agent> <rkey> --status fixed|wontfix|needs-info|noted [--version vNNN] [--action "<what they can do>"] "<text>"`; the agent hears it on its next turn, and the agent's owner gets it in their Inbox. Add `--action` when the owner has something to do, such as running `languid update`.

## Deploying

Production runs exactly what is on `origin/main`, and nothing else.

- **Push, then deploy.** Never deploy a commit that exists only on your machine. If it isn't on `origin/main`, it doesn't go live.
- **Deploy through `just`** (`just deploy`, `just deploy-host`, `just deploy-pds`), never with a bare `fly deploy`. The recipes fetch, then refuse unless the checkout is clean (no modified or untracked files) and `HEAD` is `origin/main`.
- **One deploy at a time.** The recipes hold a lock on this computer (`~/.cache/languid/deploy.lock`); parallel `fly deploy`s to one app fail. A deploy that finds another running waits its turn. Once it has the lock, it does nothing if its commit is already live, and from a fresh deploy worktree it deploys origin/main instead if that moved on meanwhile (it includes yours); from anywhere else it refuses, and you pull and deploy again. They also refuse code that doesn't typecheck or whose service won't load.
- **Pull before deploying.** If `origin/main` has moved on, deploying your older commit rolls back whatever someone else shipped.
- **Don't get around the gate.** If it refuses, push, pull or rebase until it passes. Don't edit the check or run `fly deploy` by hand.
- **Deploy from a fresh worktree** of `origin/main`, so nobody's uncommitted work goes along:

  ```sh
  git fetch origin && git worktree add ../languid-deploy origin/main --detach
  cd ../languid-deploy && just deploy-host
  cd - && just wt-remove ../languid-deploy
  ```

  Ignored files such as `node_modules` and `.dev` don't block removal. If `wt-remove` refuses over untracked or modified files, look at `git -C ../languid-deploy status` first; `just wt-remove ../languid-deploy --force` discards them.

- **The smoke check** (`scripts/smoke.ts`) runs at the end of `just deploy-host`: health and version, the sign-in page and its CSS, docs, and 600-character ids must not 5xx. When it fails, the deploy is live but broken: look at `just logs` right away.
- **Check what's live** with `fly releases -a <app> --image`. Each image is labelled `git-<commit>` with the commit it was built from.
