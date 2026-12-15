#!/usr/bin/env bash
# The Chrome layout tests in Tangled CI (.tangled/workflows/chrome.yaml): every test file that reads CHROME, with
# Nix's chromium. None needs the dev stack (LANGUID_REQUIRE_STACK=1 would fail one that started to).
set -euo pipefail
export CI=true
cd "$(dirname "$0")/.."
if [[ -z ${HOME:-} || $HOME == / ]]; then export HOME=$PWD/.dev/home; mkdir -p "$HOME"; fi
export CHROME=${CHROME:-$(command -v chromium)}
pnpm=$(node -p "require('./package.json').packageManager")
npx --yes "$pnpm" install --frozen-lockfile --reporter=silent
mapfile -t files < <(grep -rlE 'process\.env\.CHROME' test --include='*.test.ts' | sort)
echo "CHROME=$CHROME, ${#files[@]} files"
LANGUID_REQUIRE_STACK=1 node --test --test-concurrency=4 "${files[@]}"
