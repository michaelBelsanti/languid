#!/bin/sh
# Run a deploy under this computer's deploy lock, so two agents or people can't deploy at once:
# parallel `fly deploy`s to one app fight over its machine and fail (Nov 17: v117 to v120). The lock
# is a directory (mkdir is atomic everywhere, and macOS has no flock); a lock whose process is gone
# is taken over. Holding it, the checkout is checked again, so a deploy that waited never ships a
# commit origin/main has moved past.
#   deploy/fly/locked.sh <command...>
set -eu
dir="${XDG_CACHE_HOME:-$HOME/.cache}/languid"
lock="$dir/deploy.lock"
mkdir -p "$dir"
if ! mkdir "$lock" 2>/dev/null; then
  pid=$(cat "$lock/pid" 2>/dev/null || echo)
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    echo "another deploy is running: $(cat "$lock/what" 2>/dev/null || echo "pid $pid"). Wait for it, pull, and deploy again." >&2
    exit 1
  fi
  echo "taking over a stale deploy lock (pid ${pid:-unknown} is gone)" >&2
  rm -rf "$lock"
  mkdir "$lock"
fi
trap 'rm -rf "$lock"' EXIT INT TERM
echo $$ > "$lock/pid"
echo "$(git rev-parse --short HEAD) from $(pwd) since $(date '+%H:%M:%S')" > "$lock/what"
git fetch --quiet origin main
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "origin/main moved to $(git rev-parse --short origin/main) while this deploy waited; pull and deploy again" >&2
  exit 1
fi
"$@"
