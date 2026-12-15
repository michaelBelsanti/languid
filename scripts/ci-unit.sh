#!/usr/bin/env bash
# The unit test files in Tangled CI (.tangled/workflows/unit.yaml): every test file that needs no dev stack, with
# Nix's chromium so the Chrome layout tests run too. The container has no /etc/fonts and a small /dev/shm: a
# fontconfig file points at the DejaVu fonts, and a wrapper gives chromium --disable-dev-shm-usage.
set -euo pipefail
export CI=true
cd "$(dirname "$0")/.."
repo=$PWD
if [[ -z ${HOME:-} || $HOME == / ]]; then export HOME=$repo/.dev/home; mkdir -p "$HOME"; fi
echo "runner: $(nproc) CPUs, $(awk '/MemTotal/{printf "%.1f GB", $2/1048576}' /proc/meminfo) memory, load $(cut -d' ' -f1-3 /proc/loadavg)"
mkdir -p .dev/chrome
fonts=$(dirname "$(find /nix/store -maxdepth 6 -name 'DejaVuSans.ttf' 2>/dev/null | head -1)")
cat > .dev/chrome/fonts.conf <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><dir>$fonts</dir><cachedir>$repo/.dev/chrome/fc-cache</cachedir></fontconfig>
EOF
export FONTCONFIG_FILE=$repo/.dev/chrome/fonts.conf
real=${CHROME:-$(command -v chromium)}
printf '#!/usr/bin/env bash\nexec "%s" --disable-dev-shm-usage "$@"\n' "$real" > .dev/chrome/chromium
chmod +x .dev/chrome/chromium
export CHROME=$repo/.dev/chrome/chromium
pnpm=$(node -p "require('./package.json').packageManager")
npx --yes "$pnpm" install --frozen-lockfile --reporter=silent
export LANGUID_TEST_TIME_SCALE=${LANGUID_TEST_TIME_SCALE:-4}
echo "== unit tests ($SECONDS s), chromium $real"
node scripts/run-tests.ts --unit
echo "== done ($SECONDS s)"
