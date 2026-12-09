#!/bin/sh
# Run a deploy under this computer's deploy lock, so two agents or people can't deploy at once:
# parallel `fly deploy`s to one app fight over its machine and fail (Nov 17: v117 to v120). The lock
# is a directory (mkdir is atomic everywhere, and macOS has no flock); a lock whose process is gone
# is taken over.
#
# A deploy that finds the lock taken waits its turn (a queue, up to LANGUID_DEPLOY_WAIT seconds, 30
# minutes), instead of failing. Holding it, the checkout is checked again, since origin/main has often
# moved on by then:
#   - the commit is already live (a deploy that went first shipped it): nothing to do;
#   - otherwise, from a clean detached checkout (a fresh deploy worktree) with DEPLOY_RECIPE set, it moves
#     to origin/main, which includes this commit, and runs that recipe again, still holding the lock, so
#     the waiting deploys coalesce into one of the newest commit instead of several back to back;
#   - otherwise it refuses, as before: pull and deploy again.
#   DEPLOY_RECIPE=<just recipe> [DEPLOY_APP=<fly app>] deploy/fly/locked.sh <command...>
set -eu
dir="${XDG_CACHE_HOME:-$HOME/.cache}/languid"
lock="$dir/deploy.lock"
mkdir -p "$dir"

# The app the command deploys (DEPLOY_APP, or its -a), for asking Fly what's live.
app="${DEPLOY_APP:-}"
prev=""
for a in "$@"; do
  [ -z "$app" ] && [ "$prev" = "-a" ] && app="$a"
  prev="$a"
done

# The commit the app's newest finished release was built from (its git-<commit> image label), if Fly says.
live_commit() {
  [ -n "$app" ] || return 0
  fly releases -a "$app" --image --json 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{const r=JSON.parse(s).find((x)=>x.Status==="complete");const m=/:git-([0-9a-f]{7,40})$/.exec(r?.ImageRef??"");if(m)console.log(m[1])}catch{}})' || true
}

if [ "${LANGUID_DEPLOY_LOCK_HELD:-}" != "1" ]; then
  waited=0
  max="${LANGUID_DEPLOY_WAIT:-1800}"
  until mkdir "$lock" 2>/dev/null; do
    pid=$(cat "$lock/pid" 2>/dev/null || echo)
    if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
      # Gone, or still writing its pid: a lock with no pid for 5 seconds is stale.
      if [ -n "$pid" ] || [ "$waited" -ge 5 ]; then
        echo "taking over a stale deploy lock (pid ${pid:-unknown} is gone)" >&2
        rm -rf "$lock"
        continue
      fi
    fi
    if [ "$waited" -eq 0 ]; then echo "another deploy is running ($(cat "$lock/what" 2>/dev/null || echo "pid $pid")); waiting for it" >&2; fi
    if [ "$waited" -ge "$max" ]; then
      echo "gave up waiting for the other deploy after ${max}s" >&2
      exit 1
    fi
    sleep 5
    waited=$((waited + 5))
  done
  trap 'rm -rf "$lock"' EXIT INT TERM
  echo $$ > "$lock/pid"
  echo "$(git rev-parse --short HEAD) from $(pwd) since $(date '+%H:%M:%S')" > "$lock/what"
fi

git fetch --quiet origin main
head=$(git rev-parse HEAD)
main=$(git rev-parse origin/main)
if [ "$head" != "$main" ]; then
  live=$(live_commit)
  if [ -n "$live" ] && git cat-file -e "$live^{commit}" 2>/dev/null && git merge-base --is-ancestor "$head" "$live"; then
    echo "$(git rev-parse --short HEAD) is already live: ${app} runs $live, deployed while this one waited" >&2
    exit 0
  fi
  if [ -n "${DEPLOY_RECIPE:-}" ] && git merge-base --is-ancestor "$head" "$main" && [ -z "$(git status --porcelain)" ] && ! git symbolic-ref -q HEAD >/dev/null; then
    echo "origin/main moved to $(git rev-parse --short origin/main) while this deploy waited; deploying that instead (it includes $(git rev-parse --short HEAD))" >&2
    git checkout --quiet --detach "$main"
    echo "$(git rev-parse --short HEAD) from $(pwd) since $(date '+%H:%M:%S')" > "$lock/what"
    LANGUID_DEPLOY_LOCK_HELD=1 just "$DEPLOY_RECIPE"
    exit $?
  fi
  echo "origin/main moved to $(git rev-parse --short origin/main) while this deploy waited; pull and deploy again" >&2
  exit 1
fi
"$@"
