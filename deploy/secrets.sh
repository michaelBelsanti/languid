#!/bin/sh
# Languid's hosted secrets: Bitwarden Secrets Manager is the source, Fly and Modal get copies.
#   secrets.sh pds|host|runner <app> [--dry-run]   stage the keys that app needs on Fly (they take effect on the next deploy)
#   secrets.sh modal [--dry-run]                   set the Modal secret inkling-api-key (INKLING_API_KEY)
#   secrets.sh check [app]                         key names in Bitwarden, hosted.env and Fly (default languid-nimbus)
#   secrets.sh import                              copy hosted.env (and inkling-modal.key) into Bitwarden; safe to rerun
#   secrets.sh run -- <cmd> ...                    run a command with the secrets in its environment
#   secrets.sh names                               which source is used, and its key names
# Access: BWS_ACCESS_TOKEN from the environment, else the Keychain item "languid-bws", else ~/.config/languid/bws.env;
# BWS_PROJECT_ID from the environment or bws.env. Without both, it falls back to ~/.config/languid/hosted.env
# (override with LANGUID_SECRETS) and says so. LANGUID_SECRETS_SOURCE=hosted.env forces the file.
# Values never go to the screen or into argv, except `import` (bws only takes them as arguments); `modal` writes
# a 0600 temp file for a moment because the Modal CLI won't read a pipe.
set -eu

conf="$HOME/.config/languid/bws.env"
file="${LANGUID_SECRETS:-$HOME/.config/languid/hosted.env}"
inkling_key="$HOME/.config/languid/inkling-modal.key"
bws=$(command -v bws || echo "$HOME/.local/bin/bws")
die() { echo "secrets: $*" >&2; exit 1; }

# One KEY from bws.env, without sourcing it
conf_get() { [ -r "$conf" ] && sed -n "s/^$1=//p" "$conf" | tail -n 1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true; }

# Sets BWS_ACCESS_TOKEN and BWS_PROJECT_ID if they can be found; returns 1 if Bitwarden isn't usable
bws_access() {
  [ "${LANGUID_SECRETS_SOURCE:-}" = hosted.env ] && return 1
  [ -x "$bws" ] || return 1
  [ -n "${BWS_ACCESS_TOKEN:-}" ] || BWS_ACCESS_TOKEN=$(security find-generic-password -s languid-bws -w 2>/dev/null || true)
  [ -n "${BWS_ACCESS_TOKEN:-}" ] || BWS_ACCESS_TOKEN=$(conf_get BWS_ACCESS_TOKEN)
  [ -n "${BWS_PROJECT_ID:-}" ] || BWS_PROJECT_ID=$(conf_get BWS_PROJECT_ID)
  [ -n "$BWS_ACCESS_TOKEN" ] && [ -n "$BWS_PROJECT_ID" ] || return 1
  export BWS_ACCESS_TOKEN BWS_PROJECT_ID
}

# The project's secrets as JSON [{id, key, value}]
bws_list() { "$bws" secret list "$BWS_PROJECT_ID" --output json --color no; }

# KEY=value lines from hosted.env, without comments, blanks or `export`
file_lines() { [ -r "$file" ] || die "no secrets file at $file"; grep -E '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=' "$file" | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//'; }

# Loads every secret into $secrets (KEY=value lines) and names the source in $source
load() {
  if bws_access; then
    json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID; not falling back to hosted.env, which may be stale"
    secrets=$(printf '%s' "$json" | jq -r '.[] | if ((.key | type) != "string") or (.key | test("\\A[A-Za-z_][A-Za-z0-9_]*\\z") | not) then error("invalid secret key: \(.key)") elif (.value | test("\n")) then error("\(.key) has a multi-line value; Fly import takes one line per key") else "\(.key)=\(.value)" end') || exit 1
    dupes=$(printf '%s\n' "$secrets" | cut -d= -f1 | sort | uniq -d | tr '\n' ' ')
    [ -z "$dupes" ] || die "keys defined twice in Bitwarden: $dupes"
    source="Bitwarden project $BWS_PROJECT_ID"
  else
    echo "secrets: no Bitwarden access (token in Keychain \"languid-bws\" and BWS_PROJECT_ID in $conf); using $file" >&2
    secrets=$(file_lines)
    source="$file"
  fi
}

names() { printf '%s\n' "$1" | cut -d= -f1 | grep -v '^$' | sort -u; }

stage() {
  role="$1"; app="${2:?usage: secrets.sh $1 <app> [--dry-run]}"; dry="${3:-}"
  case "$role" in
    pds) pattern='PDS_JWT_SECRET|PDS_ADMIN_PASSWORD|PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX' ;;
    host) pattern='PDS_ADMIN_PASSWORD|LANGUID_SERVER_TOKEN|LANGUID_SECRET_KEY|TS_AUTHKEY|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|LANGUID_INKLING_BASE_URL|MODAL_TOKEN_ID|MODAL_TOKEN_SECRET|LANGUID_VAPID_PUBLIC_KEY|LANGUID_VAPID_PRIVATE_KEY|COMAIL_DID|COMAIL_FROM|[A-Z0-9_]+_API_KEY' ;;
    runner) pattern='TS_AUTHKEY' ;;
  esac
  load
  lines=$(printf '%s\n' "$secrets" | grep -E "^($pattern)=" || true)
  # INKLING_API_KEY is Modal's copy; the host reads LANGUID_INKLING_API_KEY
  [ "$role" = host ] && lines=$(printf '%s\n' "$lines" | grep -v '^INKLING_API_KEY=' | sed 's/^PDS_ADMIN_PASSWORD=/LANGUID_PDS_ADMIN_PASSWORD=/' || true)
  [ -n "$lines" ] || die "no $role secrets in $source"
  keys=$(names "$lines" | tr '\n' ' ')
  if [ "$dry" = --dry-run ]; then
    echo "would stage for $app from $source: $keys"
    return
  fi
  printf '%s\n' "$lines" | fly secrets import -a "$app" --stage
  echo "staged for $app from $source: $keys"
}

modal_push() {
  load
  line=$(printf '%s\n' "$secrets" | grep '^INKLING_API_KEY=' || true)
  [ -n "$line" ] || die "no INKLING_API_KEY in $source"
  if [ "${1:-}" = --dry-run ]; then
    echo "would set Modal secret inkling-api-key from $source: INKLING_API_KEY"
    return
  fi
  modal=$(command -v modal || echo "$HOME/.local/bin/modal")
  # modal wants a regular file, not a pipe: a 0600 file in a private dir, removed on exit
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT INT TERM
  (umask 077; printf '%s' "${line#*=}" | jq -R '{INKLING_API_KEY: .}' > "$tmp/modal.json")
  "$modal" secret create inkling-api-key --from-json "$tmp/modal.json" --force >/dev/null
  echo "set Modal secret inkling-api-key from $source: INKLING_API_KEY"
}

check() {
  app="${1:-languid-nimbus}"
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT INT TERM
  if bws_access; then bws_list | jq -r '.[].key' | sort -u > "$tmp/bws"; else echo "secrets: no Bitwarden access; its column is empty" >&2; : > "$tmp/bws"; fi
  if [ -r "$file" ]; then names "$(file_lines)" > "$tmp/file"; else : > "$tmp/file"; fi
  fly secrets list -a "$app" --json | jq -r '.[] | (.Name // .name)' | sort -u > "$tmp/fly"
  sort -u "$tmp/bws" "$tmp/file" "$tmp/fly" | while read -r k; do
    b=-; f=-; y=-
    grep -qxF -- "$k" "$tmp/bws" && b=bws
    grep -qxF -- "$k" "$tmp/file" && f=file
    grep -qxF -- "$k" "$tmp/fly" && y=fly
    printf '%-46s %-4s %-5s %s\n' "$k" "$b" "$f" "$y"
  done | { printf '%-46s %-4s %-5s %s\n' KEY BWS FILE "FLY ($app)"; cat; }
  echo "(the host's LANGUID_PDS_ADMIN_PASSWORD comes from PDS_ADMIN_PASSWORD; NIMBUS_* and other Fly-only keys were set by hand)"
}

import() {
  bws_access || die "import needs bws, the token (Keychain \"languid-bws\") and BWS_PROJECT_ID in $conf"
  lines=$(file_lines)
  if [ -r "$inkling_key" ] && ! printf '%s\n' "$lines" | grep -q '^INKLING_API_KEY='; then
    lines=$(printf '%s\nINKLING_API_KEY=%s' "$lines" "$(tr -d '\n' < "$inkling_key")")
  fi
  json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID"
  printf '%s\n' "$lines" | while IFS= read -r line; do
    [ -n "$line" ] || continue
    k=${line%%=*}; v=${line#*=}
    v=$(printf '%s' "$v" | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/")
    id=$(printf '%s' "$json" | jq -r --arg k "$k" '[.[] | select(.key == $k)][0].id // empty')
    if [ -z "$id" ]; then
      "$bws" secret create "$k" "$v" "$BWS_PROJECT_ID" --output none >/dev/null || die "couldn't create $k"
      echo "created $k"
    elif [ "$(printf '%s' "$json" | jq -r --arg k "$k" '[.[] | select(.key == $k)][0].value')" = "$v" ]; then
      echo "unchanged $k"
    else
      "$bws" secret edit --value "$v" "$id" --output none >/dev/null || die "couldn't update $k"
      echo "updated $k"
    fi
  done
}

run() {
  [ "${1:-}" = -- ] && shift
  [ $# -gt 0 ] || die "usage: secrets.sh run -- <cmd> ..."
  load
  echo "secrets: from $source" >&2
  nl='
'
  rest="$secrets$nl"
  while [ -n "$rest" ]; do
    line=${rest%%"$nl"*}
    rest=${rest#*"$nl"}
    [ -n "$line" ] || continue
    case "$line" in
      *=*) ;;
      *) die "invalid secret entry" ;;
    esac
    k=${line%%=*}
    v=${line#*=}
    case "$k" in
      ''|[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_]*|*[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_]*)
        die "invalid secret key: $k"
        ;;
    esac
    export "$k=$v"
  done
  unset nl rest line k v secrets
  exec "$@"
}

cmd="${1:-}"; [ $# -gt 0 ] && shift
case "$cmd" in
  pds|host|runner) stage "$cmd" "$@" ;;
  modal) modal_push "$@" ;;
  check) check "$@" ;;
  import) import ;;
  run) run "$@" ;;
  names) load; echo "source: $source"; names "$secrets" ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 1 ;;
esac
