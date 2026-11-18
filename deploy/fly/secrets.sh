#!/bin/sh
# Moved to deploy/secrets.sh (Bitwarden first, hosted.env as fallback). Kept so old commands still work.
exec "$(dirname "$0")/../secrets.sh" "$@"
