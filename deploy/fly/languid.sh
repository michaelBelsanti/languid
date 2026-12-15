#!/bin/sh
# Run languid in one of two roles (LANGUID_ROLE, set in the fly.toml):
#   host:   the languid service (`languid serve`), on all interfaces (put it behind TLS: Fly's proxy), or on
#           LANGUID_LISTEN_HOST when set.
#           State on a volume.
#   runner: a computer that runs tools for a service. It only dials out to the service
#           over HTTPS: `languid computer join` once, then `computer run`.
# Secrets (fly secrets set): host: LANGUID_PDS_ADMIN_PASSWORD, LANGUID_SERVER_TOKEN, model keys;
# runner: LANGUID_SERVICE_URL, LANGUID_JOIN_CODE (only needed for the first boot).
set -eu
: "${LANGUID_HOME:?}"
mkdir -p "$LANGUID_HOME" && chmod 700 "$LANGUID_HOME"

# No Tailscale since 2026-12-15 (Cameron): the host is public through Fly's proxy, and a crashed tailscaled had
# taken its DNS down. An old TS_AUTHKEY secret is ignored.
unset TS_AUTHKEY

# The service runs as the unprivileged `node` user. Fly mounts its volume owned by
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
