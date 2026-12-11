#!/bin/sh
# `languid` inside the image (`fly ssh console -C "languid agent create scout"`, `docker exec`): as the node user when
# the service runs as node (deploy/fly/languid.sh), so nothing it writes to LANGUID_HOME is root's and unreadable to it.
cd /app
if [ "$(id -u)" = 0 ] && [ "${LANGUID_RUN_AS_ROOT:-}" != 1 ] && [ -d "${LANGUID_HOME:-}" ] && [ "$(stat -c %U "$LANGUID_HOME")" = node ]; then
  export HOME=/home/node USER=node LOGNAME=node
  exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all -- node src/cli.ts "$@"
fi
exec node src/cli.ts "$@"
