#!/bin/sh
# Inkling 2 Small on our own GPUs, for a demo:
#   infra/modal/demo.sh on    keep one B300:4 container up, wait until it answers, then point languid-nimbus at it
#   infra/modal/demo.sh off   point languid-nimbus back at Together, then let the GPUs go
#   infra/modal/demo.sh status
# Needs the modal CLI (logged in), fly, and the key in ~/.config/languid/inkling-modal.key.
set -eu
umask 077
cd "$(dirname "$0")/../.."
APP=languid-nimbus
URL=https://cpfiffer--inkling-serve.us-east.modal.run/v1
KEY_FILE="$HOME/.config/languid/inkling-modal.key"
ENV_FILE="${LANGUID_SECRETS:-$HOME/.config/languid/hosted.env}"
export PATH="$HOME/.local/bin:$PATH" MODAL_IMAGE_BUILDER_VERSION=2025.06

tmp=""
cleanup() { if [ -n "$tmp" ]; then rm -f "$tmp"; fi; }
trap cleanup EXIT INT TERM

answers() {
  key=$(tr -d '\r\n' < "$KEY_FILE") || return 1
  [ -n "$key" ] || return 1
  case "$key" in
    *[\"\\]*) echo "demo.sh: invalid character in $KEY_FILE" >&2; return 1 ;;
  esac
  printf 'header = "Authorization: Bearer %s"\n' "$key" | curl -sf -m 20 -o /dev/null -K - "$URL/models"
}

case "${1:-}" in
on)
  # Already up: leave it be (a redeploy can replace the warm container).
  if ! answers; then
    INKLING_MIN=1 modal deploy infra/modal/inkling.py
    echo "waiting for Inkling to answer (10 minutes once Modal has a machine, which can take 20 more)..."
    start=$(date +%s)
    until answers; do
      [ $(($(date +%s) - start)) -gt 3600 ] && { echo "not answering after an hour; Languid left on Together" >&2; exit 1; }
      sleep 15
    done
    echo "answering after $(($(date +%s) - start))s"
  fi
  env_dir=$(dirname "$ENV_FILE")
  mkdir -p "$env_dir"
  tmp=$(mktemp "$env_dir/.hosted.env.XXXXXX")
  if [ -f "$ENV_FILE" ]; then
    grep -v '^LANGUID_INKLING_' "$ENV_FILE" > "$tmp" || true
  fi
  {
    printf 'LANGUID_INKLING_BASE_URL=%s\n' "$URL"
    printf 'LANGUID_INKLING_API_KEY=%s\n' "$(tr -d '\r\n' < "$KEY_FILE")"
  } >> "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  tmp=""
  deploy/fly/secrets.sh host "$APP"
  fly secrets deploy -a "$APP"
  echo "on: Inkling 2 Small on $APP now runs on Modal, free to everyone"
  ;;
off)
  env_dir=$(dirname "$ENV_FILE")
  mkdir -p "$env_dir"
  tmp=$(mktemp "$env_dir/.hosted.env.XXXXXX")
  if [ -f "$ENV_FILE" ]; then
    grep -v '^LANGUID_INKLING_' "$ENV_FILE" > "$tmp" || true
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
  tmp=""
  fly secrets unset LANGUID_INKLING_BASE_URL LANGUID_INKLING_API_KEY -a "$APP" || true
  # Stopping (not just scaling to zero) also clears any crash backoff, so the next "on" starts fresh.
  modal app stop inkling
  echo "off: Inkling back on Together; Modal GPUs released"
  ;;
status)
  fly secrets list -a "$APP" | grep LANGUID_INKLING || echo "languid-nimbus: on Together"
  modal container list | grep inkling || echo "modal: no Inkling container"
  answers && echo "endpoint: answering" || echo "endpoint: not answering"
  ;;
*) echo "usage: $0 on|off|status" >&2; exit 1 ;;
esac
