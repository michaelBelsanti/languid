#!/usr/bin/env bash
# `just check` in Tangled CI (.tangled/workflows/ci.yaml), which has no Docker. The dev stack runs as
# two plain processes, as in scripts/modal-check.sh: dev/plc/plc.cjs, and the PDS from the image
# dev/compose.yaml pins. npm has no installable build of that PDS, so this unpacks the image's files
# with crane and runs them with the image's own Node through its musl loader: no container needed.
# The image runs /app/index.ts (since PDS 0.4.600; it was /app/services/pds before).
#
# CI_PDS_ROOT points at an image already unpacked (to try this on a computer without crane);
# CI_PDS_PORT and CI_PLC_PORT move the stack off the default ports.
set -euo pipefail
export CI=true
cd "$(dirname "$0")/.."
repo=$PWD
# CI may run with HOME unset or /, which tests that scrub the home directory from reports can't tell apart.
if [[ -z ${HOME:-} || $HOME == / ]]; then export HOME=$repo/.dev/home; mkdir -p "$HOME"; fi
pds_port=${CI_PDS_PORT:-2583}
plc_port=${CI_PLC_PORT:-2582}
step() { printf '\n== %s (%ss)\n' "$1" "$SECONDS"; }

echo "runner: $(nproc) CPUs, quota $(cat /sys/fs/cgroup/cpu.max 2>/dev/null || echo none), $(awk '/MemTotal/{printf "%.1f GB", $2/1048576}' /proc/meminfo) memory, load $(cut -d' ' -f1-3 /proc/loadavg)"
step 'PDS image'
root=${CI_PDS_ROOT:-$repo/.dev/pds-image}
if [[ ! -x $root/usr/local/bin/node ]]; then
  image=$(sed -n 's/^x-pds-image: &pds-image \(.*\)$/\1/p' dev/compose.yaml)
  [[ -n $image ]] || { echo 'no x-pds-image in dev/compose.yaml'; exit 1; }
  mkdir -p "$root"
  crane export --platform linux/amd64 "$image" - | tar -x -C "$root" lib usr app
fi
pds_node() { exec "$root/lib/ld-musl-x86_64.so.1" --library-path "$root/lib:$root/usr/lib:$root/usr/local/lib" "$root/usr/local/bin/node" "$@"; }

step 'dev stack'
mkdir -p .dev/pds/blobs .dev/plc
hex() { node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"; }
cat > .dev/pds.env <<EOF
PDS_PORT=$pds_port
PDS_HOSTNAME=localhost
PDS_DEV_MODE=true
PDS_DATA_DIRECTORY=$repo/.dev/pds
PDS_BLOBSTORE_DISK_LOCATION=$repo/.dev/pds/blobs
PDS_DID_PLC_URL=http://localhost:$plc_port
PDS_SERVICE_HANDLE_DOMAINS=.test
PDS_INVITE_REQUIRED=true
PDS_JWT_SECRET=$(hex)
PDS_ADMIN_PASSWORD=$(hex)
PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(hex)
PDS_CRAWLERS=
LOG_ENABLED=true
LOG_LEVEL=error
EOF
cat > .dev/stack.env <<EOF
LANGUID_DEV_SLOT=0
LANGUID_PDS=http://127.0.0.1:$pds_port
LANGUID_PLC=http://127.0.0.1:$plc_port
EOF
(cd dev/plc && npm ci --omit=dev --no-audit --no-fund --silent)
PLC_PORT=$plc_port PLC_JOURNAL=$repo/.dev/plc/plc-ops.jsonl node dev/plc/plc.cjs > .dev/plc.log 2>&1 &
plc_pid=$!
(set -a; . .dev/pds.env; set +a; cd "$root/app" && pds_node --enable-source-maps index.ts) > .dev/pds.log 2>&1 &
pds_pid=$!
trap 'kill $plc_pid $pds_pid 2>/dev/null || true' EXIT

step 'install'
# The pnpm in package.json's packageManager, from npm: Nix's is a newer major, and the standalone
# binary pnpm would switch to can't run on Nix.
pnpm=$(node -p "require('./package.json').packageManager")
npx --yes "$pnpm" install --frozen-lockfile --reporter=silent

for i in $(seq 1 60); do
  node -e "Promise.all(['http://127.0.0.1:$pds_port/xrpc/_health', 'http://127.0.0.1:$plc_port/_health'].map((u) => fetch(u, { signal: AbortSignal.timeout(2000) }).then((r) => { if (!r.ok) throw 0 }))).then(() => process.exit(0), () => process.exit(1))" && break
  if (( i == 60 )); then echo 'dev stack did not come up'; tail -n 20 .dev/plc.log .dev/pds.log; exit 1; fi
  sleep 1
done

# CI_SHARD=k/n: one of n containers (.tangled/workflows/ci*.yaml), each with its own stack and 15 minutes, running
# its share of the stack and unit files. Shard 1 also typechecks and lints.
shard=${CI_SHARD:-1/1}
if [[ $shard == 1/* ]]; then
step 'typecheck'
npx tsc -p .
step 'lint'
# Biome's glibc binary can't run on Nix; its static musl build can (the launcher takes BIOME_BINARY).
biome=$(node -p "require('@biomejs/biome/package.json').version")
npm install --prefix .dev/biome --no-save --no-audit --no-fund --silent --force "@biomejs/cli-linux-x64-musl@$biome"
BIOME_BINARY=$repo/.dev/biome/node_modules/@biomejs/cli-linux-x64-musl/biome node scripts/lint-ratchet.ts
fi
step "test (shard $shard)"
# The Chrome layout tests run here too, with Nix's chromium. The container has no /etc/fonts and a small /dev/shm:
# a fontconfig file points at the DejaVu fonts, and a wrapper gives chromium --disable-dev-shm-usage.
mkdir -p .dev/chrome
fonts=$(dirname "$(find /nix/store -maxdepth 6 -name 'DejaVuSans.ttf' 2>/dev/null | head -1)")
printf '<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig><dir>%s</dir><cachedir>%s/.dev/chrome/fc-cache</cachedir></fontconfig>\n' "$fonts" "$repo" > .dev/chrome/fonts.conf
export FONTCONFIG_FILE=$repo/.dev/chrome/fonts.conf
printf '#!/usr/bin/env bash\nexec "%s" --disable-dev-shm-usage "$@"\n' "$(command -v chromium)" > .dev/chrome/chromium
chmod +x .dev/chrome/chromium
export CHROME=$repo/.dev/chrome/chromium
# How many files run at once: run-tests.ts sizes it from the CPU quota (cpuBudget), but this runner is shared and
# its load comes from other jobs too (load 18 before our tests began, 2026-12-15), so CI keeps the stack pool at 3,
# where it ran in 317 s on a quiet runner and 744 s at 5 on a busy one.
export LANGUID_STACK_CONCURRENCY=${LANGUID_STACK_CONCURRENCY:-3}
# Waits (test/wait.ts) and test timeouts stretch by this much here: the runner is several times slower than a workstation.
export LANGUID_TEST_TIME_SCALE=${LANGUID_TEST_TIME_SCALE:-4}
status=0
LANGUID_REQUIRE_STACK=1 npm test -- "--shard=$shard" || status=$?
# How long the PDS and PLC spent on CPU: near the stack pool's wall time means the PDS is the bottleneck.
cpu() { awk -v hz="$(getconf CLK_TCK 2>/dev/null || echo 100)" '{printf "%.0fs", ($14 + $15) / hz}' "/proc/$1/stat" 2>/dev/null || echo '?'; }
echo "PDS CPU $(cpu $pds_pid), PLC CPU $(cpu $plc_pid), load $(cut -d' ' -f1-3 /proc/loadavg)"
if [[ $status -ne 0 ]]; then
  # The PDS's own errors (LOG_LEVEL=error), for a test that saw a 500 from it.
  # Server errors only (a test reading a record that isn't there yet is a 400, not news), each one line: what failed and why.
  echo "== PDS errors"; grep -E '"level":(50|60)' .dev/pds.log | grep -v -E 'NotFound|"statusCode":4' | jq -rc '[.req.method, (.req.url // "" | split("?")[0]), .res.statusCode, .err.type, .err.message, ((.err.stack // "") | split("\n")[1:4] | join(" / "))] | map(tostring) | join(" | ")' 2>/dev/null | tail -n 30 | cut -c1-1200 || echo 'none'
  echo "== PLC log"; tail -n 20 .dev/plc.log || true
  exit $status
fi
step 'done'
