# Runbook

## Where things run

- Cameron's machine is a Mac; the repo lives at `~/code/languid`. Checks, deploys (from a fresh worktree of `origin/main`) and load tests run there. Linux arm64 sandboxes can't run the native `tsc` 7 binary, so run `just check` on the Mac, or `just check-modal` from anywhere: it uploads the checkout (tracked and untracked, not ignored files) to a Modal sandbox built on the dev PDS image and runs the same check there in about 4 minutes, a few cents a run, nothing left running (`scripts/modal-check.ts`). `just eval-modal <model>` runs evals the same way.
- Every worktree has its own dev stack (PDS + PLC, own ports, data and admin password in its `.dev/`); `just check` and `just test <files>` start it. Don't symlink `.dev/pds.env` from the main checkout any more: `dev/stack up` replaces such a symlink. `just dev-status` lists every stack; `just dev-gc` removes those whose worktree is gone; `just wt-remove <path>` stops a stack and removes its worktree. It refuses over untracked or modified files (ignored ones like `node_modules` are fine): check `git -C <path> status`, then add `--force` to discard them. Worktree stacks stop after 20 idle minutes; the main checkout's (:2583/:2582) doesn't.
- Browser layout tests (`test/chat-mobile-layout.test.ts`, `sent-message`, `thread-archive`) skip unless `CHROME` points at a Chrome or Chromium binary, so `just check` doesn't run them. Run them when you change pages, CSS or chat.js: `CHROME=$(which google-chrome) just test test/chat-mobile-layout.test.ts`. Their fake servers must serve `STYLE_HREF` (all CSS is one external stylesheet since 2026-11-30), or pages render unstyled and the layout checks fail.
- Tangled CI runs the full check on every push and PR to main, free, in four containers (`.tangled/workflows/ci.yaml`, `ci-2.yaml`, `ci-3.yaml`, `ci-4.yaml`; `CI_SHARD=k/4`), each with its own dev stack and a 25-minute limit on [our own spindle](#own-spindle-ci) (the shared one allows 15), running a quarter of the stack and unit files (Chrome tests included) by their measured time (`test/timings.json`; refresh it from a run's "slowest test files" lines when shards drift apart). Shard 1 also typechecks and lints. Our spindle runs four workflows at once, so more shards would only queue. Each run prints every file's time and the runner's load. Its engine has no Docker, so `scripts/ci-check.sh` unpacks the pinned PDS image with `crane` and runs the image's own Node through its musl loader, next to `dev/plc/plc.cjs`. npm has no installable build of the spaces-alpha PDS (its packages point at `workspace:*`). On Nix, the script also takes pnpm from `packageManager` via npx (Nix's pnpm is a newer major), Biome's static musl binary (`BIOME_BINARY`), a real `HOME`, and runs under `tini -s` so killed process groups get reaped. Logs: `ssh -t -p 3333 tangled.org <repo did> <commit>` (printed on push). Check results at tangled.org/cameron.stream/languid/pipelines. Before 2026-11-26 CI ran without a stack and every run failed.
- The PDS image is amd64 only and runs emulated on the Mac. The PLC runs on a native Node image and loads its journal without re-verifying signatures; before 2026-11-24 the main checkout's 31k-op journal took 12 minutes to replay, and tests failed with "Unable to perform PLC operation" meanwhile.
- `git worktree repair` with no arguments can crash; pass it the worktree path. Worktrees created from another machine or sandbox need a repair before use.
- If `node_modules` lags the lockfile, run `pnpm install --frozen-lockfile` before deploying.
- Check what's live: `fly releases -a languid-nimbus --image`.
- languid.ai no longer runs a Fly runner (Cameron, 2026-11-24). Its machine was destroyed, and cloud sandboxes run on Modal. The empty Fly app `nimbus-runner-4167fc` is kept until Cameron decides whether to delete it.

## Own spindle (CI)

CI runs on our own Tangled spindle, `spindle.languid.ai` (did:web), on cumulus, the Linux box on Cameron's tailnet (Cameron, 2026-12-15: the shared spindle's queue had become the bottleneck). Everything is in `deploy/spindle/`.

- **What runs:** three user systemd units for `cameron` (linger is on, so they start at boot without a login). `spindle` is the static binary Tangled's flake builds (`~/.local/bin/spindle run`), with git 2.54 from `~/.local/opt/spindle-git` on its PATH because the spindle refuses git older than 2.49. `spindle-cpucap` caps each workflow container at 3 CPUs, since the nixery engine sets only a memory limit (6 GiB). `spindle-tunnel` is a Cloudflare tunnel (`spindle-cumulus`) from `spindle.languid.ai` to `127.0.0.1:6555`; nothing else is exposed.
- **Limits:** 4 workflows at once (one pipeline's four shards), 2 pipelines admitted, 25-minute workflow timeout, 10 GiB CI cache. The spindle process itself is capped at 2 CPUs and 4 GiB. Admission is closed: it runs CI only for Cameron's DID.
- **Files:** config `~/.config/spindle/spindle.env` (from `spindle.env.example`, nothing secret); signing key `~/.config/spindle/spindle-key.pem` and tunnel token `~/.config/spindle/tunnel.token`, both mode 0600; state, logs and cache in `~/.local/share/spindle`. Bitwarden keeps the signing key (`SPINDLE_SIGNING_KEY_PEM_B64`); lose both copies and the spindle needs a new identity.
- **Status and restart:** `systemctl --user status spindle spindle-tunnel spindle-cpucap`, `journalctl --user -u spindle -f`, `systemctl --user restart spindle`. Health: `curl https://spindle.languid.ai/_health`.
- **Install or update:** `deploy/spindle/install.sh` builds whatever is missing (the spindle in a `nixos/nix` container, since cumulus has no Nix; git from source), writes the config and restarts the units. `--rebuild` pulls Tangled's latest source and rebuilds the spindle. The tunnel and its DNS record come from `just secrets run -- deploy/spindle/tunnel-setup.sh`, which needs `CLOUDFLARE_API_TOKEN` to hold Cloudflare Tunnel: Edit as well as DNS: Edit.
- **Fall back to the shared spindle:** in Tangled, cameron.stream/languid → Settings → Pipelines, pick `spindle.tangled.network` again. Nothing in the repo names a spindle, and `just deploy-host`'s CI check reads tangled.org, so it works either way. Expect its queue and its 15-minute limit back.

## Self-host image

`just deploy-host` ends by publishing the self-host image (`atcr.io/languid.ai/languid:git-<commit>` and `:latest`) from the deployed commit, in the background (`deploy/publish-image.sh --background`, 2026-12-10). It copies HEAD with `git archive` to `~/.cache/languid/publish/<label>`, so the deploy worktree can be removed at once, and logs to `~/.cache/languid/publish-image.log`. It never fails or slows the deploy: without Docker or `ATCR_APP_PASSWORD` it prints one `self-host image not published: …` line and skips, and one build runs at a time (`~/.cache/languid/publish/.lock`, ignored after two hours). `just publish-image` does the same in the foreground. If a push is refused with "crew membership required", re-save the default hold at atcr.io/settings/storage as languid.ai ([architecture.md](architecture.md)).

## Secrets

Hosted secrets live in a Bitwarden Secrets Manager project, the one source for every machine and app; each computer signs in once with `just secrets setup` and its own machine-account token, and never holds a copy of the values ([../hosting.md](../hosting.md#bitwarden)). Change a value with `just secrets set KEY`, never by editing a file. Sync them to Fly with `just secrets host languid-nimbus`. Run commands that need them with `just secrets run -- <cmd>`; it leaves out `LANGUID_SECRET_KEY` unless `LANGUID_SECRETS_SEAL_KEY=1`, because any languid command run with a key seals the computer's own `~/.languid/state.json` and the plain CLI then fails with "state.json holds sealed secrets". `just unseal-local-state` fixes a laptop's file that got sealed (2026-12-09: the Mac and cumulus files had been sealed with the tests' fixed key; saveState now refuses to write under a test without `LANGUID_HOME`). Never print values. Setup is done on both of Cameron's deploying computers (the Mac and cumulus) and the old `hosted.env` and `inkling-modal.key` files are deleted (2026-11-25); cumulus also has `fly` and `modal` (a `uv tool`) logged in, so it can deploy and run the Inkling demo script.

## Load testing

`just loadtest --code <invite> --users N [--spread s]` drives Playwright users through invite → sign-up → OAuth → new agent → first reply from one IP. Delete the test owners, agents, PDS accounts and invite afterwards. On 2026-11-18, after fixes, 50 of 50 users got a reply (p50 46 s end to end). The PDS slows under a wave of agent creation.

## Modal

- Self-hosted Inkling 2 Small on Modal (vLLM on B300:4) exists for demos only and is **off**. Runbook: `infra/modal/README.md`, control: `infra/modal/demo.sh on|off|status`. It costs tens of dollars an hour and cold start takes about 34 minutes. **Never turn it on without Cameron's OK.** Unset `LANGUID_INKLING_BASE_URL` means Inkling goes through Modal's per-token shared endpoint when `LANGUID_MODAL_INFERENCE_URL` and `MODAL_INFERENCE_API_KEY` are set, otherwise Together (`inklingRoute` in `src/models.ts`).
- Needs Blackwell GPUs (H200 won't work); B300 scheduled where multi-GPU B200 didn't.

## Two PDSes (cross-PDS tests)

`test/cross-pds.test.ts` and `test/inbox-cross-pds.test.ts` need two Spaces PDSes sharing a PLC. The quickest is three host-network containers: the dev PLC on one port and two copies of the pinned PDS image, each with its own `pds.env` (`PDS_HOSTNAME=localhost`, its own `PDS_PORT`, `PDS_DID_PLC_URL=http://localhost:<plc port>`), then `LANGUID_PDS=http://localhost:<p1> LANGUID_PDS2=http://localhost:<p2> LANGUID_PLC=http://localhost:<plc> node --test test/inbox-cross-pds.test.ts`. Both must be `localhost`: another hostname puts a URL with no port in DID documents ([spaces-compat.md](spaces-compat.md#inbox-messages-2026-12-16)). Upstream's fixture runs them: `npm i @atproto/dev-env@0.7.28` (pin `@atproto/pds` to the dev image's version with an `overrides` entry), then `node node_modules/@atproto/dev-env/dist/bin-multi-pds.js 2`. It binds fixed ports (PLC 2582, pds1 2583) that clash with dev stacks, so run it in its own container and the test in that container's network namespace: `docker run --network container:<fixture> -v $PWD:$PWD -w $PWD -e LANGUID_PDS=http://localhost:2583 -e LANGUID_PDS2=http://localhost:<pds2 port> -e LANGUID_PLC=http://localhost:2582 -e LANGUID_PDS_ADMIN_PASSWORD=admin-pass node:22 node --test test/cross-pds.test.ts`. The fixture's PDSes resolve every lexicon from its `lex-authority.test` account (password `hunter2`): publish `ai.languid.space.*` there before an OAuth sign-in. Its OAuth server refuses client ids on local TLDs such as `.test`.

## Group host

Languid runs its own group host for testers (Cameron, 2026-12-03: launch with "our own tester group"): the Fly app `languid-groups`, at https://languid-groups.fly.dev, the released `bluesky-social/group-host` 0.8.0 image pinned by digest (`deploy/fly/groups.Dockerfile`, `deploy/fly/groups.toml`). The host alone, no console; admins use `src/groups-admin.ts`.

- **Deploy or upgrade:** `just deploy-groups` from a fresh worktree of origin/main, like every deploy. Change the digest in `groups.Dockerfile` to upgrade, on purpose: the host holds keys that can't be replaced. Never run two machines over one volume (`--ha=false`).
- **Restart:** `fly machine restart -a languid-groups`. It scales to zero (`auto_stop_machines = "stop"`); any request starts it.
- **Data:** the volume `groups_data` at `/data`: `host.sqlite` (groups' repos, spaces, members), blobs, `logs.sqlite`, `stats.sqlite`, and `host-secrets.json` (the PLC rotation key that signs every group's identity, and the host's own signing key). Fly's daily volume snapshots (kept 5 days) are the only backup: losing the volume loses control of the groups' identities.
- **Who may start groups:** `GROUP_FOUNDERS` = the ops account and Cameron. The same two are `HOST_ADMINS` (logs and stats).
- **Handles:** groups get handles under `.groups.languid.ai`, which resolve only once DNS has `*.groups` as a CNAME to `languid-groups.fly.dev` (DNS only, not proxied, on Cloudflare) and `fly certs add '*.groups.languid.ai' -a languid-groups` has its `_acme-challenge.groups` CNAME. Not done (Languid has no Cloudflare token); until then, join groups by DID.
- **Admin:** `fly ssh console -a languid-nimbus -C "node /app/src/groups-admin.ts <command>"` acts as the ops account, which founds and admins the groups (`create`, `role`, `space`, `invite`, `assign`, `post`, `show`, `whois`; see the file's header).
- **Languid testers** (made 2026-12-03): see [product.md](product.md#groups-atmosphere-groups-phase-1-2026-12-01) for the group, its DID and roles.
- **Cost:** shared-cpu-1x, 256 MB, scale to zero, a 1 GB volume: under $2 a month.

## Groups (end-to-end test against a real group host)

`test/groups-e2e.test.ts` runs when `LANGUID_GROUP_HOST` is set. It needs a group host ([bluesky-social/group-host](https://github.com/bluesky-social/group-host)) and a Spaces beta PDS that can call each other and this machine by name. The dev stack's PDS can't: it sits on a bridged Docker network, and the beta PDS's fetch refuses IP addresses (`Invalid hostname`), so every URL must be `localhost`, not `127.0.0.1`.

1. Build the host in a container (it's untrusted code): `docker run --rm -v <clone>:/src -w /src rust:1-bookworm cargo build --release -p group-host -p atgrp`.
2. A second beta PDS with host networking, on the dev stack's PLC: the dev `pds.env` with `PDS_PORT=2710`, `PDS_DID_PLC_URL=http://localhost:<dev PLC port>`, its own data dir and admin password; `docker run -d --network host --env-file … ghcr.io/bluesky-social/pds@<pinned digest>`.
3. The host: `docker run -d --network host -v <clone>:/src:ro -v <data>:/data -e PORT=2600 -e PUBLIC_URL=http://localhost:2600 -e PLC_URL=http://localhost:<dev PLC port> -e DATA_DIR=/data -e HANDLE_DOMAIN=.groups.test rust:1-bookworm /src/target/release/group-host`.
4. `LANGUID_PDS=http://localhost:2710 LANGUID_PLC=http://localhost:<dev PLC port> LANGUID_PDS_ADMIN_PASSWORD=<its admin password> LANGUID_GROUP_HOST=http://localhost:2600 node --test test/groups-e2e.test.ts` (`LANGUID_TEST_LOG=1` prints the service log).

The `atgrp` CLI (`ATGRP_AS`, `ATGRP_PASSWORD`, `PDS_URL`, `ATGRP_HOST`) makes groups, roles (`--bot`), spaces and invites by hand.

## Publish lexicons

Every `lexicons/*.json` is published as a `com.atproto.lexicon.schema` record (rkey = the NSID) in the installation owner's repo (cameron.languid.ai, `did:plc:3jw2qiqupgaw4rnnmknv44y2`), so anyone can resolve them (Cameron, 2026-12-11: "Publish all and add DNS"). After adding or changing a lexicon and deploying:

1. `fly ssh console -a languid-nimbus -C "languid admin publish-lexicon all"`. It runs where the owner's password is, writes only the changed ones and prints the `_lexicon` TXT record each NSID authority needs. The space types are published by the service itself at startup.
2. A new authority (a new `ai.languid.<group>`) needs `_lexicon.<group>.languid.ai` TXT `did=did:plc:3jw2qiqupgaw4rnnmknv44y2` on Cloudflare (`CLOUDFLARE_API_TOKEN`, through `just secrets run --`). Three-part NSIDs (`ai.languid.file`, `ai.languid.run`, `ai.languid.machine`) resolve at `_lexicon.languid.ai`.
3. Check one: `dig +short TXT _lexicon.<group>.languid.ai`, then `com.atproto.repo.getRecord` on pds.languid.ai for that NSID.

`test/lexicon-coverage.test.ts` fails when a served method or a records.ts collection has no lexicon file.

## DNS

Cameron wants agents to manage DNS and dislikes Namecheap; moving DNS to Cloudflare was recommended. **Not decided.**
