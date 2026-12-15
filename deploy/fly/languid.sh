#!/bin/sh
# Run languid in one of two roles (LANGUID_ROLE, set in the fly.toml):
#   host:   the languid service (`languid serve`). With TS_AUTHKEY it listens only on its tailnet address,
#           unless LANGUID_URL is https:// (a public address through Fly's proxy): then on every
#           interface, tailnet included. Without TS_AUTHKEY, on all interfaces (put it behind TLS), or on
#           LANGUID_LISTEN_HOST when set.
#           State on a volume.
#   runner: a computer that runs tools for a service. It only dials out to the service (over the
#           tailnet, or HTTPS): `languid computer join` once, then `computer run`.
# Secrets (fly secrets set): TS_AUTHKEY; host: LANGUID_PDS_ADMIN_PASSWORD, LANGUID_SERVER_TOKEN, model keys;
# runner: LANGUID_SERVICE_URL, LANGUID_JOIN_CODE (only needed for the first boot).
set -eu
: "${LANGUID_HOME:?}"
mkdir -p "$LANGUID_HOME" && chmod 700 "$LANGUID_HOME"

use_tailnet=0
if [ -n "${TS_AUTHKEY:-}" ]; then
  use_tailnet=1
  KEY="$TS_AUTHKEY"
  unset TS_AUTHKEY
  TS_STATE="${TS_STATE_DIR:-/var/lib/tailscale}"
  mkdir -p "$TS_STATE" && chmod 700 "$TS_STATE"
  # tailscaled is kept running by a small loop: the shell below execs into node, which never reaps or restarts a
  # child, so a tailscaled that exits stays a zombie and the tailnet is gone until a restart (2026-12-15). It
  # comes back from its saved state on its own, without `tailscale up`.
  (
    while :; do
      tailscaled --state="$TS_STATE/tailscaled.state" --socket=/var/run/tailscale/tailscaled.sock || true
      echo "languid: tailscaled exited; starting it again in 5 s" >&2
      sleep 5
    done
  ) &
  for i in $(seq 1 50); do [ -S /var/run/tailscale/tailscaled.sock ] && break; sleep 0.2; done
  # An auth key (tskey-auth-...) or an OAuth client secret (tskey-client-...), which never expires.
  # A client secret needs tags (TS_TAGS); TS_EPHEMERAL picks the node's lifetime.
  case "$KEY" in
    tskey-client-*\?*) ;;
    tskey-client-*) KEY="$KEY?ephemeral=${TS_EPHEMERAL:-true}&preauthorized=true" ;;
  esac
  ts_key_dir=$(umask 077 && mktemp -d)
  trap 'rm -rf "$ts_key_dir"' EXIT INT TERM
  ts_key_file="$ts_key_dir/authkey"
  (umask 077; printf '%s' "$KEY" > "$ts_key_file")
  unset KEY
  # --accept-dns=false: Tailscale must not take over /etc/resolv.conf. On 2026-12-15 tailscaled died, its resolver
  # (100.100.100.100) went with it, and every outbound call from the host (PDS, PLC, OAuth, models) timed out.
  # Nothing here needs MagicDNS names; Fly's resolver also knows the *.internal names. --reset applies exactly these
  # flags over the preferences saved in TS_STATE, which still accept DNS.
  set -- --reset --accept-dns=false --authkey="file:$ts_key_file" --hostname="${TS_HOSTNAME:-nimbus-fly}"
  if [ -n "${TS_TAGS:-}" ]; then
    set -- "$@" --advertise-tags="$TS_TAGS"
  fi
  tailscale up "$@"
  rm -rf "$ts_key_dir"
  trap - EXIT INT TERM
fi
unset TS_AUTHKEY KEY

# The service runs as the unprivileged `node` user once root's part (Tailscale) is done. Fly mounts its volume owned by
# root, so LANGUID_HOME is handed to node first, only when something in it isn't node's yet (a boot doesn't chown the
# whole volume every time). LANGUID_RUN_AS_ROOT=1 (fly secrets set) keeps root, as before, without a rebuild.
as_service() {
  if [ "$(id -u)" = 0 ] && [ "${LANGUID_RUN_AS_ROOT:-}" != 1 ] && id node >/dev/null 2>&1 && command -v setpriv >/dev/null 2>&1; then
    if [ -n "$(find "$LANGUID_HOME" ! -user node -print -quit)" ]; then
      echo "languid: giving $LANGUID_HOME to the node user" >&2
      chown -R node:node "$LANGUID_HOME"
    fi
    export HOME=/home/node USER=node LOGNAME=node
    exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all -- "$@"
  fi
  exec "$@"
}

case "${LANGUID_ROLE:-runner}" in
  host)
    unset LANGUID_JOIN_CODE
    if [ "$use_tailnet" = 1 ]; then
      # A public HTTPS URL means Fly's proxy forwards to us too: listen everywhere, not just the tailnet.
      case "${LANGUID_URL:-}" in
        https://*) as_service node src/cli.ts serve --tailnet --host 0.0.0.0 --port "${PORT:-2590}" ;;
      esac
      as_service node src/cli.ts serve --tailnet --port "${PORT:-2590}"
    fi
    # LANGUID_LISTEN_HOST: 127.0.0.1 when the container shares the computer's network (selfhost --host-network).
    as_service node src/cli.ts serve --host "${LANGUID_LISTEN_HOST:-0.0.0.0}" --port "${PORT:-2590}"
    ;;
  runner)
    # Joined already. State files from before the rename say "machine" instead of "computer".
    if grep -qE '"(computer|machine)"' "$LANGUID_HOME/state.json" 2>/dev/null; then
      unset LANGUID_JOIN_CODE
      exec node src/cli.ts computer run
    fi
    : "${LANGUID_SERVICE_URL:?set LANGUID_SERVICE_URL}"
    : "${LANGUID_JOIN_CODE:?set LANGUID_JOIN_CODE (from: languid computer invite)}"
    exec node src/cli.ts computer join "$LANGUID_SERVICE_URL" --name "${LANGUID_COMPUTER_NAME:-${LANGUID_MACHINE_NAME:-fly}}" --yes --foreground
    ;;
  *)
    echo "unknown LANGUID_ROLE: $LANGUID_ROLE" >&2
    exit 1
    ;;
esac
