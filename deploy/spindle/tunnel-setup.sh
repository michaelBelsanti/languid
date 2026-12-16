#!/bin/sh
# Creates the Cloudflare tunnel "spindle-cumulus" (remotely managed), its ingress and the spindle.languid.ai CNAME.
# Run as: just secrets run -- deploy/spindle/tunnel-setup.sh   (needs CLOUDFLARE_API_TOKEN with Tunnel:Edit + DNS:Edit)
set -eu
acct=8ea5e976be7f9cf01ea8f5dbb0c3ed66; zone=56769d3c1881eda34443d2f14eead837; host=spindle.languid.ai
api() { m=$1; p=$2; shift 2; curl -sS -X "$m" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'content-type: application/json' "https://api.cloudflare.com/client/v4$p" "$@"; }
id=$(api GET "/accounts/$acct/cfd_tunnel?name=spindle-cumulus&is_deleted=false" | jq -r '.result[0].id // empty')
if [ -z "$id" ]; then
  id=$(api POST "/accounts/$acct/cfd_tunnel" --data '{"name":"spindle-cumulus","config_src":"cloudflare"}' | jq -r '.result.id // empty')
  [ -n "$id" ] || { echo "couldn't create the tunnel" >&2; exit 1; }
  echo "created tunnel $id"
fi
api PUT "/accounts/$acct/cfd_tunnel/$id/configurations" --data "{\"config\":{\"ingress\":[{\"hostname\":\"$host\",\"service\":\"http://127.0.0.1:6555\"},{\"service\":\"http_status:404\"}]}}" | jq -c '{ingress: .success}'
rec=$(api GET "/zones/$zone/dns_records?name=$host" | jq -r '.result[0].id // empty')
body="{\"type\":\"CNAME\",\"name\":\"$host\",\"content\":\"$id.cfargotunnel.com\",\"proxied\":true,\"comment\":\"Tangled spindle on cumulus\"}"
if [ -z "$rec" ]; then api POST "/zones/$zone/dns_records" --data "$body" | jq -c '{dns_created: .success, errors}'
else api PUT "/zones/$zone/dns_records/$rec" --data "$body" | jq -c '{dns_updated: .success, errors}'; fi
umask 077
api GET "/accounts/$acct/cfd_tunnel/$id/token" | jq -r '.result' > "$HOME/.config/spindle/tunnel.token"
[ -s "$HOME/.config/spindle/tunnel.token" ] && echo "tunnel token written to ~/.config/spindle/tunnel.token"
