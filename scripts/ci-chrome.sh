#!/usr/bin/env bash
# The Chrome layout tests in Tangled CI (.tangled/workflows/chrome.yaml): every test file that reads CHROME, with
# Nix's chromium. None needs the dev stack (LANGUID_REQUIRE_STACK=1 would fail one that started to).
#
# The container has no /etc/fonts and a small /dev/shm: a fontconfig file points at the DejaVu fonts, and a
# wrapper gives chromium --disable-dev-shm-usage. Failures are reported but don't fail the workflow until they
# pass here (LANGUID_CHROME_GATE=1 makes them fail it).
set -euo pipefail
export CI=true
cd "$(dirname "$0")/.."
repo=$PWD
if [[ -z ${HOME:-} || $HOME == / ]]; then export HOME=$repo/.dev/home; mkdir -p "$HOME"; fi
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
mapfile -t files < <(grep -rlE 'process\.env\.CHROME' test --include='*.test.ts' | sort)
echo "chromium $real, fonts in ${fonts:-nowhere}, ${#files[@]} files"
status=0
LANGUID_REQUIRE_STACK=1 node --test --test-concurrency=4 "${files[@]}" || status=$?
if [[ $status -ne 0 && ${LANGUID_CHROME_GATE:-} != 1 ]]; then
  echo "Chrome tests failed (exit $status): reported, not gating yet (LANGUID_CHROME_GATE=1 gates)"
  exit 0
fi
exit $status
