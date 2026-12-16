# languid tasks. `just` lists them. Deploys ship exactly what's pushed to origin/main (see AGENTS.md).

host_app := "languid-nimbus"
pds_app := "languid-pds"
# Each image is tagged with the commit it was built from: fly releases -a <app> --image
# Images build on Depot (--depot=true), never on a builder app in our Fly account: that app keeps a 50 GB disk billed all month.
label := "git-" + `git rev-parse --short=12 HEAD`
# The self-host image (deploy/selfhost/Dockerfile) that selfhost/install.sh pulls. Override with LANGUID_IMAGE.
selfhost_image := env("LANGUID_IMAGE", "atcr.io/languid.ai/languid")

# List recipes
default:
    @just --list --unsorted

# Typecheck, lint and run every test against this checkout's dev stack (started if needed)
check:
    ./dev/stack up --quiet
    npx tsc -p .
    node scripts/lint-ratchet.ts
    LANGUID_REQUIRE_STACK=1 npm test

# Biome lint ratchet: fails if any rule's warning count rises above lint-baseline.json
lint:
    node scripts/lint-ratchet.ts

# Rewrite lint-baseline.json from the current code (run after removing warnings)
lint-baseline:
    node scripts/lint-ratchet.ts --update

# Check each Connection's MCP server against the internet: it answers, and signs in as src/connections.ts says
connections-check:
    node scripts/connections-check.ts

# Run some tests against this checkout's dev stack: just test test/agents.test.ts [more files]
test +files:
    ./dev/stack up --quiet
    LANGUID_REQUIRE_STACK=1 node --env-file=.dev/stack.env --import=./test/setup-home.ts --test {{files}}

# Run standalone unit tests (no Docker stack required)
test-unit:
    node scripts/run-tests.ts --unit

# `just check` in a Modal sandbox (no local Docker or CPU): just check-modal [test files]
check-modal *files:
    node scripts/modal-check.ts {{files}}

# Eval cases in a Modal sandbox, with the providers' keys from the secrets source: just eval-modal xai/grok-4.7 [--trials 1] [case.json]
eval-modal model *args:
    deploy/secrets.sh run -- node scripts/modal-check.ts --eval --model {{model}} {{args}}

# Run eval cases on a model, within the dev stack's eval agent: just eval xai/grok-4.7 [--trials 5] [evals/cases/pin-block.json]
eval model *args:
    node scripts/eval.ts --model {{model}} {{args}}

# Import an outside eval pack as cases, checked against its own solutions (no model, no cost): just eval-import gsm8k [--limit 200] [--split train] [--holdout auto|hash|all|none] [--out dir]
eval-import *args:
    node scripts/eval-import.ts {{args}}

# Review eval case files for what would make them grade wrongly (vague lines, several criteria in one, checks an empty reply passes…), with no model: just eval-review [--problems] [case.json | dir]
eval-review *args:
    node scripts/eval-review.ts {{args}}

# Check that each eval case's checks tell its labelled examples (evals/examples) apart, with no model: just eval-validate [--judge] [case.json]
eval-validate *args:
    node scripts/eval-validate.ts {{args}}

# Publish the community suite (evals/cases) as public records with a suite pinning them; a dry run without --write: just secrets run -- just eval-publish [--write]
eval-publish *args:
    node scripts/eval-publish.ts {{args}}

# An agent's past social replies (JSONL rows, schema in src/social-sft.ts) as SFT examples in Languid's current format: just social-sft in.jsonl outdir --context thread.atif.json [--owner-did did] [--owner-handle h]… [--show]
social-sft input outdir *args:
    node scripts/social-history-to-sft.ts {{input}} {{outdir}} {{args}}

# The community suite's train split as training data (JSONL): SFT examples, or --pairs for preference pairs; never a held-out case
community-dataset *args:
    node scripts/community-dataset.ts {{args}}

# Have the dev stack's factory agent build every spec in evals/factory: just factory anthropic/claude-sonnet-5-5 [--judge provider/model] [--trials 3]
factory model *args:
    node scripts/factory.ts --model {{model}} {{args}}

# Start this checkout's dev stack (PDS + PLC). Main: :2583/:2582; each worktree gets its own ports and data
# Screenshot a page of this checkout, signed in, on the dev stack with a scripted model: just see --help
see *args:
    @./dev/stack up --quiet
    @node --env-file=.dev/stack.env scripts/see.ts {{args}}

# Write docs/context/features.json from the route table (test/routes-dispatch.test.ts checks it)
features:
    node scripts/features.ts

dev-up:
    ./dev/stack up

# Stop this checkout's dev stack (data stays in .dev)
dev-down:
    ./dev/stack down

# Every checkout's dev stack: ports, state, idle time
dev-status:
    ./dev/stack status

# Stop and forget dev stacks whose worktree is gone
dev-gc:
    ./dev/stack gc

# Print this checkout's LANGUID_PDS and LANGUID_PLC as exports: eval "$(just dev-env)"
dev-env:
    @./dev/stack env

# Stop a worktree's dev stack, then remove the worktree: just wt-remove ../languid-foo [--force]
wt-remove path *flags:
    ./dev/stack forget {{path}}
    git worktree remove {{flags}} {{path}}

# Remove finished worktrees: clean, idle 24 hours, and on origin (dev/wt-gc). --dry-run lists them; --hours N
wt-gc *flags:
    dev/wt-gc {{flags}}

# Run wt-gc daily on this computer (a systemd user timer; it runs origin/main's dev/wt-gc)
wt-gc-install:
    dev/wt-gc-install

# Ship languid code everywhere: check, then the service and this computer's runner
deploy: _clean check
    LANGUID_KEEP_WORKTREE=1 just deploy-host
    just restart-local-runner
    @echo "deployed $(git rev-parse --short HEAD)"
    @dev/wt-gc --deployed

# Deploy the languid service (Fly, tailnet only), then smoke-check it (scripts/smoke.ts): fails loudly if the live service is broken.
# Waits its turn behind another deploy; if origin/main moved meanwhile, deploys that (deploy/fly/locked.sh)
deploy-host: _clean _ci _preflight
    DEPLOY_RECIPE=deploy-host DEPLOY_APP={{host_app}} deploy/fly/locked.sh sh -c 'fly deploy . -a {{host_app}} --config deploy/fly/host.toml --image-label {{label}} --depot=true && node scripts/smoke.ts https://languid.ai --version {{trim_start_match(label, "git-")}}'
    @# The self-host image, from the same commit, in the background: never fails or slows the deploy.
    -deploy/publish-image.sh {{label}} --background
    @# Job workers run the service's own code (src/job-worker.ts): same commit, or jobs run on the host.
    -modal deploy infra/modal/jobs.py >/dev/null && echo "job workers (languid-jobs) deployed" || echo "job workers not deployed: trials run on the host until: modal deploy infra/modal/jobs.py"
    @# Languid on the Modal PDS, end to end. The deploy is live by now: a failure exits non-zero (the script
    @# writes an ops event) and says how to roll back.
    @just e2e-modal-pds || { echo "\n✗ E2E FAILED after deploying $(git rev-parse --short HEAD): the deploy is live. Look: just logs; languid errors list --source cli" >&2; echo "  Roll back: git revert $(git rev-parse --short HEAD) && git push origin main, then just deploy-host from a fresh worktree" >&2; echo "  Releases (git-<commit> labels): fly releases -a {{host_app}} --image" >&2; exit 1; }
    @# A deploy worktree (detached at origin/main, clean) removes itself: it has nothing left to do.
    @dev/wt-gc --deployed

# Languid end to end on the Modal PDS as its test account: sign in, send a message, the run finishes, the thread reads back (scripts/e2e-modal-pds.ts)
e2e-modal-pds *args:
    deploy/secrets.sh run -- node scripts/e2e-modal-pds.ts {{args}}

# Build and push the self-host image from origin/main to ATCR (atproto's container registry), as the Languid account: <image>:git-<commit> and :latest. Needs ATCR_APP_PASSWORD in the secrets source (an app password of LANGUID_BRAND_HANDLE's account)
publish-image: _clean
    LANGUID_IMAGE={{selfhost_image}} deploy/publish-image.sh {{label}}

# Deploy the PDS (rarely needed: it doesn't run languid code)
deploy-pds: _clean
    DEPLOY_RECIPE=deploy-pds deploy/fly/locked.sh fly deploy . -a {{pds_app}} --config deploy/fly/pds.toml --image-label {{label}} --depot=true --ha=false

# Deploy the group host for Atmosphere groups (groups.languid.ai): the released bluesky-social/group-host image
deploy-groups: _clean
    DEPLOY_RECIPE=deploy-groups deploy/fly/locked.sh fly deploy . -a languid-groups --config deploy/fly/groups.toml --image-label {{label}} --depot=true --ha=false

# Restart this computer's runner (systemd user unit) so it runs the checked-out code
restart-local-runner:
    systemctl --user restart languid-runner
    @sleep 2 && systemctl --user is-active languid-runner

# The service, runners and computers at a glance
status:
    fly status -a {{host_app}}
    systemctl --user is-active languid-runner
    node src/cli.ts computer list

# Follow logs: host, pds or local
logs which="host":
    #!/usr/bin/env sh
    case "{{which}}" in
      host) exec fly logs -a {{host_app}} ;;
      pds) exec fly logs -a {{pds_app}} ;;
      local) exec journalctl --user -u languid-runner -f ;;
      *) echo "logs: host, pds or local" >&2; exit 1 ;;
    esac

# Run a languid command on the hosted service, e.g. just remote agent list
remote +args:
    fly ssh console -a {{host_app}} -C "languid {{args}}"

# Shared feedback for coding agents: unanswered items as JSON; extra flags pass through (--status, --kind, --limit). Reply with: languid feedback reply
[positional-arguments]
read-feedback *args:
    @node src/cli.ts feedback --open --json "$@"

# Hosted secrets from Bitwarden (hosted.env as fallback): setup, pds|host|runner <app> [--dry-run], modal, check [app], import [--from-fly <app>], set|unset|get KEY, run -- <cmd>, names
[positional-arguments]
secrets *args:
    @deploy/secrets.sh "$@"

# The signed Android app, checked with apksigner; --publish (clean origin/main only) serves it at https://languid.ai/android/languid.apk
android-release *args:
    @scripts/android-release.sh {{args}}

# Desktop: Mac on a Mac, Linux and Windows in Docker on Linux or with --linux-windows. Add --publish from clean origin/main.
desktop-release *args:
    @scripts/desktop-release.sh {{args}}

# Open a laptop's ~/.languid/state.json that a command run with the service's sealing key sealed
unseal-local-state:
    @LANGUID_SECRETS_SEAL_KEY=1 deploy/secrets.sh run -- node scripts/unseal-local-state.ts

# Refuse to deploy code that can't start: typecheck, then load the service's modules the way the image does
# Tangled CI on this commit (scripts/ci-status.ts). Off while the CI infra is being improved (Cameron, 2026-12-16):
# it prints CI's status once, without waiting, and deploys. LANGUID_DEPLOY_REQUIRE_CI=1 turns the gate back on:
# CI must have passed, waiting while it runs (LANGUID_CI_WAIT seconds, 20 minutes); then
# LANGUID_DEPLOY_SKIP_CI="<why>" skips it, for emergencies only.
_ci:
    #!/usr/bin/env sh
    set -eu
    if [ -z "${LANGUID_DEPLOY_REQUIRE_CI:-}" ]; then
      node scripts/ci-status.ts "$(git rev-parse HEAD)" || echo "(CI isn't required to deploy; LANGUID_DEPLOY_REQUIRE_CI=1 requires it)" >&2
      exit 0
    fi
    if [ -n "${LANGUID_DEPLOY_SKIP_CI:-}" ]; then
      echo "deploying WITHOUT a CI verdict for $(git rev-parse --short HEAD): $LANGUID_DEPLOY_SKIP_CI" >&2
      exit 0
    fi
    node scripts/ci-status.ts "$(git rev-parse HEAD)" --wait "${LANGUID_CI_WAIT:-1200}" || {
      echo "deploy refused: Tangled CI hasn't passed on $(git rev-parse --short HEAD). Fix it and push, or in an emergency: LANGUID_DEPLOY_SKIP_CI=\"<why>\" just deploy-host" >&2
      exit 1
    }

_preflight:
    #!/usr/bin/env sh
    set -eu
    [ -d node_modules ] || pnpm install --frozen-lockfile --prefer-offline --silent
    npx tsc -p .
    node scripts/env-check.ts
    node -e "import('./src/server.ts').then(() => process.exit(0), (e) => { console.error('deploy refused: the service fails to load: ' + e.message); process.exit(1) })"

# Refuse to deploy anything but what's pushed: a clean checkout whose HEAD is origin/main
_clean:
    #!/usr/bin/env sh
    set -eu
    # Deploys run from a linked worktree (git worktree add ../languid-deploy origin/main --detach), never
    # from the main checkout, where other work lives. LANGUID_DEPLOY_ANY_CHECKOUT=1 skips this, for emergencies.
    if [ "$(git rev-parse --path-format=absolute --git-dir)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ] && [ -z "${LANGUID_DEPLOY_ANY_CHECKOUT:-}" ]; then
      echo "deploy refused: this is the main checkout. Deploy from a fresh worktree:" >&2
      echo "  git fetch origin && git worktree add ../languid-deploy origin/main --detach && cd ../languid-deploy && just deploy-host" >&2
      exit 1
    fi
    git fetch --quiet origin main
    if [ -n "$(git status --porcelain)" ]; then
      echo "uncommitted or untracked files; deploy from a clean checkout of origin/main:" >&2
      git status --short >&2
      exit 1
    fi
    head=$(git rev-parse HEAD)
    pushed=$(git rev-parse origin/main)
    [ "$head" = "$pushed" ] && exit 0
    short() { git rev-parse --short "$1"; }
    if git merge-base --is-ancestor "$pushed" "$head"; then
      echo "$(short HEAD) has commits that aren't on origin/main ($(short origin/main)); push first" >&2
    elif git merge-base --is-ancestor "$head" "$pushed"; then
      echo "$(short HEAD) is behind origin/main ($(short origin/main)); pull first, or you'd roll back what's pushed" >&2
    else
      echo "$(short HEAD) and origin/main ($(short origin/main)) have diverged; rebase onto origin/main and push first" >&2
    fi
    exit 1

# Load test the new-user path from this computer (one address, like a room): just loadtest --code <invite> --users 20 [--spread 60]
loadtest *args:
    node scripts/loadtest.ts {{args}}
