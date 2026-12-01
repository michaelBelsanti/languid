# Runbook

## Where things run

- Cameron's machine is a Mac; the repo lives at `~/code/languid`. Checks, deploys (from a fresh worktree of `origin/main`) and load tests run there. Linux arm64 sandboxes can't run the native `tsc` 7 binary, so run `just check` on the Mac, or `just check-modal` from anywhere: it uploads the checkout (tracked and untracked, not ignored files) to a Modal sandbox built on the dev PDS image and runs the same check there in about 4 minutes, a few cents a run, nothing left running (`scripts/modal-check.ts`). `just eval-modal <model>` runs evals the same way.
- Every worktree has its own dev stack (PDS + PLC, own ports, data and admin password in its `.dev/`); `just check` and `just test <files>` start it. Don't symlink `.dev/pds.env` from the main checkout any more: `dev/stack up` replaces such a symlink. `just dev-status` lists every stack; `just dev-gc` removes those whose worktree is gone; `just wt-remove <path>` stops a stack and removes its worktree. It refuses over untracked or modified files (ignored ones like `node_modules` are fine): check `git -C <path> status`, then add `--force` to discard them. Worktree stacks stop after 20 idle minutes; the main checkout's (:2583/:2582) doesn't.
- Tangled CI (`.tangled/workflows/ci.yaml`) runs the full check (typecheck, lint, every test against a dev stack) on every push and PR to main, free, in about 5 minutes. Its engine has no Docker, so `scripts/ci-check.sh` unpacks the pinned PDS image with `crane` and runs the image's own Node through its musl loader, next to `dev/plc/plc.cjs`. npm has no installable build of the spaces-alpha PDS (its packages point at `workspace:*`). On Nix, the script also takes pnpm from `packageManager` via npx (Nix's pnpm is a newer major), Biome's static musl binary (`BIOME_BINARY`), a real `HOME`, and runs under `tini -s` so killed process groups get reaped. Logs: `ssh -t -p 3333 tangled.org <repo did> <commit>` (printed on push). Check results at tangled.org/cameron.stream/languid/pipelines. Before 2026-11-26 CI ran without a stack and every run failed.
- The PDS image is amd64 only and runs emulated on the Mac. The PLC runs on a native Node image and loads its journal without re-verifying signatures; before 2026-11-24 the main checkout's 31k-op journal took 12 minutes to replay, and tests failed with "Unable to perform PLC operation" meanwhile.
- `git worktree repair` with no arguments can crash; pass it the worktree path. Worktrees created from another machine or sandbox need a repair before use.
- If `node_modules` lags the lockfile, run `pnpm install --frozen-lockfile` before deploying.
- Check what's live: `fly releases -a languid-nimbus --image`.
- languid.ai no longer runs a Fly runner (Cameron, 2026-11-24). Its machine was destroyed, and cloud sandboxes run on Modal. The empty Fly app `nimbus-runner-4167fc` is kept until Cameron decides whether to delete it.

## Secrets

Hosted secrets live in a Bitwarden Secrets Manager project, the one source for every machine and app; each computer signs in once with `just secrets setup` and its own machine-account token, and never holds a copy of the values ([../hosting.md](../hosting.md#bitwarden)). Change a value with `just secrets set KEY`, never by editing a file. Sync them to Fly with `just secrets host languid-nimbus`. Run commands that need them with `just secrets run -- <cmd>`. Never print values. Setup is done on both of Cameron's deploying computers (the Mac and cumulus) and the old `hosted.env` and `inkling-modal.key` files are deleted (2026-11-25); cumulus also has `fly` and `modal` (a `uv tool`) logged in, so it can deploy and run the Inkling demo script.

## Load testing

`just loadtest --code <invite> --users N [--spread s]` drives Playwright users through invite → sign-up → OAuth → new agent → first reply from one IP. Delete the test owners, agents, PDS accounts and invite afterwards. On 2026-11-18, after fixes, 50 of 50 users got a reply (p50 46 s end to end). The PDS slows under a wave of agent creation.

## Modal

- Self-hosted Inkling 2 Small on Modal (vLLM on B300:4) exists for demos only and is **off**. Runbook: `infra/modal/README.md`, control: `infra/modal/demo.sh on|off|status`. It costs tens of dollars an hour and cold start takes about 34 minutes. **Never turn it on without Cameron's OK.** Unset `LANGUID_INKLING_BASE_URL` means Inkling goes through Modal's per-token shared endpoint when `LANGUID_MODAL_INFERENCE_URL` and `MODAL_INFERENCE_API_KEY` are set, otherwise Together (`inklingRoute` in `src/models.ts`).
- Needs Blackwell GPUs (H200 won't work); B300 scheduled where multi-GPU B200 didn't.

## Two PDSes (cross-PDS tests)

`test/cross-pds.test.ts` needs two Spaces PDSes sharing a PLC. Upstream's fixture runs them: `npm i @atproto/dev-env@0.7.28` (pin `@atproto/pds` to the dev image's version with an `overrides` entry), then `node node_modules/@atproto/dev-env/dist/bin-multi-pds.js 2`. It binds fixed ports (PLC 2582, pds1 2583) that clash with dev stacks, so run it in its own container and the test in that container's network namespace: `docker run --network container:<fixture> -v $PWD:$PWD -w $PWD -e LANGUID_PDS=http://localhost:2583 -e LANGUID_PDS2=http://localhost:<pds2 port> -e LANGUID_PLC=http://localhost:2582 -e LANGUID_PDS_ADMIN_PASSWORD=admin-pass node:22 node --test test/cross-pds.test.ts`. The fixture's PDSes resolve every lexicon from its `lex-authority.test` account (password `hunter2`): publish `ai.languid.space.*` there before an OAuth sign-in. Its OAuth server refuses client ids on local TLDs such as `.test`.

## DNS

Cameron wants agents to manage DNS and dislikes Namecheap; moving DNS to Cloudflare was recommended. **Not decided.**
