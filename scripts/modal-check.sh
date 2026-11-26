#!/usr/bin/env bash
# `just check` inside a Modal sandbox (scripts/modal-check.ts uploads the checkout to /repo and runs
# this). The dev stack runs here as two plain processes instead of Docker containers: the PDS from the
# image this sandbox is built on (the same image dev/compose.yaml pins), and dev/plc/plc.cjs.
# Dependencies come from the registry each run (about 20 s): a cache on a Modal Volume was slower.
set -euo pipefail
cd /repo
step() { printf '\n== %s (%ss)\n' "$1" "$SECONDS"; }

step 'git'
# lint-ratchet reads git to point at changed lines; the upload has no history, so give it one commit.
git init -q && git add -A && git -c user.email=check@languid.invalid -c user.name=check commit -qm check

step 'dev stack'
# The PDS refuses a bare IP for the PLC, as it would in compose, where the PLC is the host `plc`.
grep -q ' plc$' /etc/hosts || echo '127.0.0.1 plc' >> /etc/hosts
mkdir -p .dev/pds/blobs .dev/plc
hex() { openssl rand -hex 32; }
cat > .dev/pds.env <<EOF
PDS_PORT=2583
PDS_HOSTNAME=localhost
PDS_DEV_MODE=true
PDS_DATA_DIRECTORY=/repo/.dev/pds
PDS_BLOBSTORE_DISK_LOCATION=/repo/.dev/pds/blobs
PDS_DID_PLC_URL=http://plc:2582
PDS_SERVICE_HANDLE_DOMAINS=.test
PDS_INVITE_REQUIRED=true
PDS_JWT_SECRET=$(hex)
PDS_ADMIN_PASSWORD=$(hex)
PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(hex)
PDS_CRAWLERS=
LOG_ENABLED=false
EOF
cat > .dev/stack.env <<EOF
LANGUID_DEV_SLOT=0
LANGUID_PDS=http://127.0.0.1:2583
LANGUID_PLC=http://127.0.0.1:2582
EOF
(cd dev/plc && npm ci --omit=dev --no-audit --no-fund --silent)
PLC_PORT=2582 PLC_JOURNAL=/repo/.dev/plc/plc-ops.jsonl node dev/plc/plc.cjs > /tmp/plc.log 2>&1 &
(set -a; . /repo/.dev/pds.env; set +a; cd /app/services/pds && exec node --enable-source-maps --import=@atproto/pds/telemetry index.ts) > /tmp/pds.log 2>&1 &

step 'install'
pnpm install --frozen-lockfile --reporter=silent

for i in $(seq 1 60); do
  curl -fs -m 2 http://127.0.0.1:2583/xrpc/_health >/dev/null && curl -fs -m 2 http://127.0.0.1:2582/_health >/dev/null && break
  if (( i == 60 )); then echo 'dev stack did not come up'; tail -20 /tmp/plc.log /tmp/pds.log; exit 1; fi
  sleep 1
done

# `--eval <eval.ts args>`: run eval cases against this stack instead of the checks (`just eval-modal`).
if [[ ${1:-} == --eval ]]; then
  shift
  step 'eval'
  node scripts/eval.ts "$@"
  step 'done'
  exit
fi

step 'typecheck'
npx tsc -p .
step 'lint'
node scripts/lint-ratchet.ts
step 'test'
# With files named, only those (like `just test`); otherwise every test.
if (( $# )); then LANGUID_REQUIRE_STACK=1 node --env-file=.dev/stack.env --test "$@"; else LANGUID_REQUIRE_STACK=1 npm test; fi
step 'done'
