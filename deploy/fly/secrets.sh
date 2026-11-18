#!/bin/sh
# Push secrets from one local file to the Fly apps that need them, so each value is set once.
#   deploy/fly/secrets.sh pds <app>      PDS_JWT_SECRET, PDS_ADMIN_PASSWORD, PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX
#   deploy/fly/secrets.sh host <app>     LANGUID_PDS_ADMIN_PASSWORD, LANGUID_SERVER_TOKEN, LANGUID_SECRET_KEY, TS_AUTHKEY, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, LANGUID_INKLING_BASE_URL, MODAL_TOKEN_ID, MODAL_TOKEN_SECRET, model keys (*_API_KEY)
#   deploy/fly/secrets.sh runner <app>   TS_AUTHKEY (also set LANGUID_SERVICE_URL and LANGUID_JOIN_CODE; see docs/hosting.md)
# Secrets are staged; they take effect on the next deploy (or run `fly secrets deploy -a <app>`).
# The file (default ~/.config/languid/hosted.env, override with LANGUID_SECRETS) holds KEY=value lines; keep it mode 0600.
set -eu
role="${1:?usage: secrets.sh pds|host|runner <app>}"
app="${2:?usage: secrets.sh pds|host|runner <app>}"
file="${LANGUID_SECRETS:-$HOME/.config/languid/hosted.env}"
[ -r "$file" ] || { echo "no secrets file at $file" >&2; exit 1; }

case "$role" in
  pds) pattern='PDS_JWT_SECRET|PDS_ADMIN_PASSWORD|PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX' ;;
  host) pattern='PDS_ADMIN_PASSWORD|LANGUID_SERVER_TOKEN|LANGUID_SECRET_KEY|TS_AUTHKEY|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|LANGUID_INKLING_BASE_URL|MODAL_TOKEN_ID|MODAL_TOKEN_SECRET|[A-Z0-9_]+_API_KEY' ;;
  runner) pattern='TS_AUTHKEY' ;;
  *) echo "unknown role: $role (pds, host or runner)" >&2; exit 1 ;;
esac

lines=$(grep -E "^($pattern)=" "$file" | sed 's/^PDS_ADMIN_PASSWORD=/LANGUID_PDS_ADMIN_PASSWORD=/' || true)
[ "$role" = pds ] && lines=$(grep -E "^($pattern)=" "$file" || true)
[ -n "$lines" ] || { echo "no $role secrets in $file" >&2; exit 1; }
echo "$lines" | fly secrets import -a "$app" --stage
echo "staged for $app: $(echo "$lines" | cut -d= -f1 | tr '\n' ' ')"
