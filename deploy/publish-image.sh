#!/usr/bin/env sh
# Build the self-host image (deploy/selfhost/Dockerfile) from this checkout's HEAD and push it to ATCR
# as <image>:<label> and :latest, logged in as the Languid account (LANGUID_BRAND_HANDLE, with
# ATCR_APP_PASSWORD from the secrets source).
#
#   deploy/publish-image.sh <label>                 in the foreground (just publish-image)
#   deploy/publish-image.sh <label> --background    after a deploy (just deploy-host): copies HEAD
#       with git archive to ~/.cache/languid/publish/<label>, builds there in the background with its
#       log in ~/.cache/languid/publish-image.log, and returns at once. It never fails: without
#       Docker or the ATCR login it prints one line and skips. One build at a time.
set -eu
label=${1:?usage: deploy/publish-image.sh <label> [--background]}
case $label in git-[0-9a-f]*) ;; *) echo "label must be git-<commit>, not $label" >&2; exit 1 ;; esac
case $label in *[!0-9a-z-]*) echo "label must be git-<commit>, not $label" >&2; exit 1 ;; esac
image=${LANGUID_IMAGE:-atcr.io/languid.ai/languid}
cache="${XDG_CACHE_HOME:-$HOME/.cache}/languid"

if [ "${2:-}" = --background ]; then
  warn() { echo "self-host image not published: $*" >&2; exit 0; }
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 || warn "Docker isn't running here (run just publish-image later)"
  deploy/secrets.sh get ATCR_APP_PASSWORD >/dev/null 2>&1 || warn "no ATCR_APP_PASSWORD in the secrets source"
  mkdir -p "$cache/publish"
  # A lock left by a build that died (a reboot, say) stops counting after two hours.
  find "$cache/publish/.lock" -maxdepth 0 -mmin +120 -exec rmdir {} \; 2>/dev/null || true
  if ! mkdir "$cache/publish/.lock" 2>/dev/null; then warn "another image build is running ($cache/publish/.lock)"; fi
  dir="$cache/publish/$label"
  rm -rf "$dir" && mkdir -p "$dir"
  git archive HEAD | tar -x -C "$dir" || { rmdir "$cache/publish/.lock"; warn "couldn't copy HEAD"; }
  log="$cache/publish-image.log"
  # The copy is the build context and the script, so the deploy's worktree can go right away.
  (cd "$dir" && LANGUID_IMAGE="$image" LANGUID_PUBLISH_LOCK="$cache/publish/.lock" nohup sh deploy/publish-image.sh "$label" >"$log" 2>&1 &)
  echo "publishing the self-host image $image:$label in the background; log: $log"
  exit 0
fi

finish() {
  status=$?
  [ -n "${LANGUID_PUBLISH_LOCK:-}" ] && rmdir "$LANGUID_PUBLISH_LOCK" 2>/dev/null
  # A background build removes its own copy of the code.
  case "$PWD" in "$cache/publish/"*) cd / && rm -rf "$cache/publish/$label" ;; esac
  exit "$status"
}
trap finish EXIT

user=$(deploy/secrets.sh get LANGUID_BRAND_HANDLE 2>/dev/null) || { echo "no LANGUID_BRAND_HANDLE in the secrets source" >&2; exit 1; }
token=$(deploy/secrets.sh get ATCR_APP_PASSWORD 2>/dev/null) || { echo "no ATCR_APP_PASSWORD in the secrets source: make an app password for $user (Settings → Privacy and security → App passwords), then: just secrets set ATCR_APP_PASSWORD" >&2; exit 1; }
printf '%s' "$token" | docker login "${image%%/*}" -u "$user" --password-stdin >/dev/null
docker build -f deploy/selfhost/Dockerfile --build-arg LANGUID_COMMIT="${label#git-}" -t "$image:$label" -t "$image:latest" .
docker push "$image:$label"
docker push "$image:latest"
echo "published $image:$label and :latest ($(date -u +%FT%TZ))"
