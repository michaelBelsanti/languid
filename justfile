# languid tasks. `just` lists them. Deploys ship exactly what's pushed to origin/main (see AGENTS.md).

host_app := "languid-nimbus"
runner_app := "nimbus-runner-4167fc"
pds_app := "languid-pds"
# Each image is tagged with the commit it was built from: fly releases -a <app> --image
# Images build on Depot (--depot=true), never on a builder app in our Fly account: that app keeps a 50 GB disk billed all month.
label := "git-" + `git rev-parse --short=12 HEAD`

# List recipes
default:
    @just --list --unsorted

# Typecheck and run every test; fails if the dev stack isn't up (just dev-up)
check:
    npx tsc -p .
    LANGUID_REQUIRE_STACK=1 npm test

# Run eval cases on a model, within the dev stack's eval agent: just eval xai/grok-4.7 [--trials 5] [evals/cases/pin-block.json]
eval model *args:
    node scripts/eval.ts --model {{model}} {{args}}

# Have the dev stack's factory agent build every spec in evals/factory: just factory anthropic/claude-sonnet-5-5 [--judge provider/model] [--trials 3]
factory model *args:
    node scripts/factory.ts --model {{model}} {{args}}

# Start the local dev stack (PDS on :2583, PLC on :2582)
dev-up:
    ./dev/stack up

# Ship languid code everywhere: check, then the service, the Fly runner and this computer's runner
deploy: _clean check deploy-host deploy-runner restart-local-runner
    @echo "deployed $(git rev-parse --short HEAD)"

# Deploy the languid service (Fly, tailnet only)
deploy-host: _clean _preflight
    deploy/fly/locked.sh fly deploy . -a {{host_app}} --config deploy/fly/host.toml --image-label {{label}} --depot=true

# Deploy the Fly runner. It stays suspended for cost: this skips the deploy unless a runner machine is already started, or you pass start=yes (deploying creates and starts a machine).
deploy-runner app=runner_app start="no": _clean _preflight
    #!/usr/bin/env sh
    set -eu
    started=$(fly machine list -a {{app}} --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s||"[]").filter(m=>m.state==="started").length))')
    if [ "$started" = 0 ] && [ "{{start}}" != "yes" ]; then
      echo "Skipped the Fly runner {{app}}: it's suspended to save money, and deploying would start it."
      echo "To deploy and start it anyway: just deploy-runner start=yes"
      exit 0
    fi
    deploy/fly/locked.sh fly deploy . -a {{app}} --config deploy/fly/runner.toml --image-label {{label}} --depot=true

# Deploy the PDS (rarely needed: it doesn't run languid code)
deploy-pds: _clean
    deploy/fly/locked.sh fly deploy . -a {{pds_app}} --config deploy/fly/pds.toml --image-label {{label}} --depot=true --ha=false

# Restart this computer's runner (systemd user unit) so it runs the checked-out code
restart-local-runner:
    systemctl --user restart languid-runner
    @sleep 2 && systemctl --user is-active languid-runner

# The service, runners and computers at a glance
status:
    fly status -a {{host_app}}
    fly status -a {{runner_app}}
    systemctl --user is-active languid-runner
    node src/cli.ts computer list

# Follow logs: host, runner, pds or local
logs which="host":
    #!/usr/bin/env sh
    case "{{which}}" in
      host) exec fly logs -a {{host_app}} ;;
      runner) exec fly logs -a {{runner_app}} ;;
      pds) exec fly logs -a {{pds_app}} ;;
      local) exec journalctl --user -u languid-runner -f ;;
      *) echo "logs: host, runner, pds or local" >&2; exit 1 ;;
    esac

# Run a languid command on the hosted service, e.g. just remote agent list
remote +args:
    fly ssh console -a {{host_app}} -C "languid {{args}}"

# Shared feedback for coding agents: unanswered items as JSON; extra flags pass through (--status, --kind, --limit). Reply with: languid feedback reply
[positional-arguments]
read-feedback *args:
    @node src/cli.ts feedback --open --json "$@"

# Hosted secrets from Bitwarden (hosted.env as fallback): pds|host|runner <app> [--dry-run], modal, check [app], import, run -- <cmd>, names
[positional-arguments]
secrets *args:
    @deploy/secrets.sh "$@"

# Refuse to deploy code that can't start: typecheck, then load the service's modules the way the image does
_preflight:
    #!/usr/bin/env sh
    set -eu
    [ -d node_modules ] || pnpm install --frozen-lockfile --prefer-offline --silent
    npx tsc -p .
    node -e "import('./src/server.ts').then(() => process.exit(0), (e) => { console.error('deploy refused: the service fails to load: ' + e.message); process.exit(1) })"

# Refuse to deploy anything but what's pushed: a clean checkout whose HEAD is origin/main
_clean:
    #!/usr/bin/env sh
    set -eu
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
