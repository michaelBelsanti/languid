#!/bin/sh
# Inkling 2 Small on our own GPUs, for a demo:
#   infra/modal/demo.sh on    keep one B300:4 container up, wait until it answers, then point languid-nimbus at it
#   infra/modal/demo.sh off   point languid-nimbus back at Together, then let the GPUs go
#   infra/modal/demo.sh status
# Needs the modal CLI (logged in), fly, and INKLING_API_KEY in the secrets source (`just secrets`).
set -eu
umask 077
cd "$(dirname "$0")/../.."
APP=languid-nimbus
URL=https://cpfiffer--inkling-serve.us-east.modal.run/v1
SECRETS=deploy/secrets.sh
export PATH="$HOME/.local/bin:$PATH" MODAL_IMAGE_BUILDER_VERSION=2025.06

key=$("$SECRETS" get INKLING_API_KEY | tr -d '\r\n')
[ -n "$key" ] || { echo "demo.sh: no INKLING_API_KEY" >&2; exit 1; }

answers() {
  case "$key" in
    *[\"\\]*) echo "demo.sh: invalid character in INKLING_API_KEY" >&2; return 1 ;;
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
  printf '%s' "$URL" | "$SECRETS" set LANGUID_INKLING_BASE_URL
  printf '%s' "$key" | "$SECRETS" set LANGUID_INKLING_API_KEY
  "$SECRETS" host "$APP"
  fly secrets deploy -a "$APP"
  echo "on: Inkling 2 Small on $APP now runs on Modal, free to everyone"
  ;;
off)
  "$SECRETS" unset LANGUID_INKLING_BASE_URL LANGUID_INKLING_API_KEY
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
