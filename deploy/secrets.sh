#!/bin/sh
# Languid's hosted secrets: Bitwarden Secrets Manager is the source, Fly and Modal get copies.
#   secrets.sh setup                               install bws and store this machine's access token (once per machine)
#   secrets.sh pds|host|runner <app> [--dry-run]   stage the keys that app needs on Fly (they take effect on the next deploy)
#   secrets.sh modal [--dry-run]                   set the Modal secrets inkling-api-key (INKLING_API_KEY) and languid-steps (LANGUID_STEP_SECRET)
#   secrets.sh check [app]                         key names in Bitwarden, hosted.env and Fly (default languid-nimbus)
#   secrets.sh import [--from-fly <app>]           copy hosted.env (and inkling-modal.key), or an app's Fly-only keys, into Bitwarden
#   secrets.sh set KEY < value | unset KEY ...     change one secret in the source
#   secrets.sh get KEY                             one value on stdout, for scripts
#   secrets.sh run -- <cmd> ...                    run a command with the secrets in its environment
#                                                  (not LANGUID_SECRET_KEY unless LANGUID_SECRETS_SEAL_KEY=1)
#   secrets.sh names                               which source is used, and its key names
# Access: BWS_ACCESS_TOKEN from the environment, else the macOS Keychain or Linux keyring item "languid-bws", else
# ~/.config/languid/bws.env (mode 0600); BWS_PROJECT_ID from the environment or bws.env. Without both, it falls back
# to ~/.config/languid/hosted.env (override with LANGUID_SECRETS) and says so. LANGUID_SECRETS_SOURCE=hosted.env
# forces the file. Values never go to the screen, except from `get`; bws only takes them as arguments, so `import` and
# `set` put them in its argv for a moment; `modal` writes a 0600 temp file for a moment because the Modal CLI won't read a pipe.
set -eu

dir="$HOME/.config/languid"
conf="$dir/bws.env"
file="${LANGUID_SECRETS:-$dir/hosted.env}"
inkling_key="$dir/inkling-modal.key"
bws=$(command -v bws || echo "$HOME/.local/bin/bws")
bws_version=2.1.0
die() { echo "secrets: $*" >&2; exit 1; }

# One KEY from bws.env, without sourcing it
conf_get() { [ -r "$conf" ] && sed -n "s/^$1=//p" "$conf" | tail -n 1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true; }

# Sets KEY in bws.env (0600), keeping its other lines
conf_set() {
  mkdir -p "$dir"; chmod 700 "$dir"
  tmp=$(mktemp "$dir/.bws.env.XXXXXX")
  { [ -r "$conf" ] && grep -v "^$1=" "$conf" || true; printf '%s=%s\n' "$1" "$2"; } > "$tmp"
  chmod 600 "$tmp"; mv "$tmp" "$conf"
}

# The access token from the OS keyring: Keychain on macOS, libsecret (secret-tool) elsewhere
keyring_get() {
  if [ "$(uname -s)" = Darwin ]; then security find-generic-password -s languid-bws -w 2>/dev/null || true
  elif command -v secret-tool >/dev/null 2>&1; then secret-tool lookup service languid-bws 2>/dev/null || true
  fi
}

# Sets BWS_ACCESS_TOKEN and BWS_PROJECT_ID if they can be found; returns 1 if Bitwarden isn't usable
bws_access() {
  [ "${LANGUID_SECRETS_SOURCE:-}" = hosted.env ] && return 1
  [ -x "$bws" ] || return 1
  [ -n "${BWS_ACCESS_TOKEN:-}" ] || BWS_ACCESS_TOKEN=$(keyring_get)
  if [ -z "$BWS_ACCESS_TOKEN" ] && [ -r "$conf" ]; then
    [ -z "$(find "$conf" \( -perm -040 -o -perm -004 \) -print)" ] || die "$conf is readable by others; chmod 600 it"
    BWS_ACCESS_TOKEN=$(conf_get BWS_ACCESS_TOKEN)
  fi
  [ -n "${BWS_PROJECT_ID:-}" ] || BWS_PROJECT_ID=$(conf_get BWS_PROJECT_ID)
  [ -n "$BWS_ACCESS_TOKEN" ] && [ -n "$BWS_PROJECT_ID" ] || return 1
  export BWS_ACCESS_TOKEN BWS_PROJECT_ID
}

# The project's secrets as JSON [{id, key, value}]
bws_list() { "$bws" secret list "$BWS_PROJECT_ID" --output json --color no; }

# Creates or updates KEY in the project; $json is the current list. Prints created/updated/unchanged.
bws_put() {
  k="$1"; v="$2"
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
}

# KEY=value lines from hosted.env, without comments, blanks or `export`
file_lines() { [ -r "$file" ] || die "no secrets file at $file"; grep -E '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=' "$file" | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//'; }

# Rewrites hosted.env without KEY, then with KEY=value if a value is given
file_put() {
  mkdir -p "$(dirname "$file")"
  tmp=$(mktemp "$(dirname "$file")/.hosted.env.XXXXXX")
  { [ -r "$file" ] && grep -v "^$1=" "$file" || true; [ $# -lt 2 ] || printf '%s=%s\n' "$1" "$2"; } > "$tmp"
  chmod 600 "$tmp"; mv "$tmp" "$file"
}

# Loads every secret into $secrets (KEY=value lines) and names the source in $source
load() {
  if bws_access; then
    json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID; not falling back to hosted.env, which may be stale"
    secrets=$(printf '%s' "$json" | jq -r '.[] | if ((.key | type) != "string") or (.key | test("\\A[A-Za-z_][A-Za-z0-9_]*\\z") | not) then error("invalid secret key: \(.key)") elif (.value | test("\n")) then error("\(.key) has a multi-line value; Fly import takes one line per key") else "\(.key)=\(.value)" end') || exit 1
    dupes=$(printf '%s\n' "$secrets" | cut -d= -f1 | sort | uniq -d | tr '\n' ' ')
    [ -z "$dupes" ] || die "keys defined twice in Bitwarden: $dupes"
    source="Bitwarden project $BWS_PROJECT_ID"
  else
    echo "secrets: no Bitwarden access (run \`just secrets setup\`); using $file" >&2
    secrets=$(file_lines)
    source="$file"
  fi
}

names() { printf '%s\n' "$1" | cut -d= -f1 | grep -v '^$' | sort -u; }

valid_key() { printf '%s' "$1" | grep -Eq '^[A-Za-z_][A-Za-z0-9_]*$' || die "invalid key: $1"; }

stage() {
  role="$1"; app="${2:?usage: secrets.sh $1 <app> [--dry-run]}"; dry="${3:-}"
  case "$role" in
    pds) pattern='PDS_JWT_SECRET|PDS_ADMIN_PASSWORD|PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX|PDS_RATE_LIMIT_BYPASS_KEY' ;;
    host) pattern='PDS_ADMIN_PASSWORD|PDS_RATE_LIMIT_BYPASS_KEY|LANGUID_SERVER_TOKEN|LANGUID_SECRET_KEY|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|STRIPE_WEBHOOK_SECRET_TEST|LANGUID_INKLING_BASE_URL|LANGUID_PROVIDER_DIAGNOSTICS|MODAL_TOKEN_ID|MODAL_TOKEN_SECRET|LANGUID_STEP_SECRET|LANGUID_REMOTE_STEPS|LANGUID_VAPID_PUBLIC_KEY|LANGUID_VAPID_PRIVATE_KEY|LANGUID_OAUTH_KEYS|COMAIL_DID|COMAIL_FROM|[A-Z0-9_]+_API_KEY' ;;
    runner) pattern='TS_AUTHKEY' ;;
  esac
  load
  lines=$(printf '%s\n' "$secrets" | grep -E "^($pattern)=" || true)
  # INKLING_API_KEY is Modal's copy; the host reads LANGUID_INKLING_API_KEY
  [ "$role" = host ] && lines=$(printf '%s\n' "$lines" | grep -v '^INKLING_API_KEY=' | sed -e 's/^PDS_ADMIN_PASSWORD=/LANGUID_PDS_ADMIN_PASSWORD=/' -e 's/^PDS_RATE_LIMIT_BYPASS_KEY=/LANGUID_PDS_RATE_LIMIT_BYPASS_KEY=/' || true)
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
  step=$(printf '%s\n' "$secrets" | grep '^LANGUID_STEP_SECRET=' || true)
  [ -n "$line$step" ] || die "no INKLING_API_KEY or LANGUID_STEP_SECRET in $source"
  if [ "${1:-}" = --dry-run ]; then
    [ -n "$line" ] && echo "would set Modal secret inkling-api-key from $source: INKLING_API_KEY"
    [ -n "$step" ] && echo "would set Modal secret languid-steps from $source: LANGUID_STEP_SECRET, LANGUID_STEP_HOST"
    return 0
  fi
  modal=$(command -v modal || echo "$HOME/.local/bin/modal")
  # modal wants a regular file, not a pipe: a 0600 file in a private dir, removed on exit
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT INT TERM
  if [ -n "$line" ]; then
    (umask 077; printf '%s' "${line#*=}" | jq -R '{INKLING_API_KEY: .}' > "$tmp/modal.json")
    "$modal" secret create inkling-api-key --from-json "$tmp/modal.json" --force >/dev/null
    echo "set Modal secret inkling-api-key from $source: INKLING_API_KEY"
  fi
  if [ -n "$step" ]; then
    # Remote step and job workers (infra/modal/steps.py, jobs.py) call back to the service here. They get no secret:
    # each spawn hands its worker a short-lived token (src/worker-token.ts), and LANGUID_STEP_SECRET stays on the host.
    (umask 077; jq -n --arg host "${LANGUID_STEP_HOST:-https://languid.ai}" '{LANGUID_STEP_HOST: $host}' > "$tmp/steps.json")
    "$modal" secret create languid-steps --from-json "$tmp/steps.json" --force >/dev/null
    echo "set Modal secret languid-steps: LANGUID_STEP_HOST"
  fi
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
  echo "(the host's LANGUID_PDS_ADMIN_PASSWORD and LANGUID_PDS_RATE_LIMIT_BYPASS_KEY come from the PDS_ names; NIMBUS_* are unused leftovers)"
}

import() {
  if [ "${1:-}" = --from-fly ]; then fly_import "${2:?usage: secrets.sh import --from-fly <app>}"; return; fi
  bws_access || die "import needs Bitwarden access; run \`just secrets setup\` first"
  lines=$(file_lines)
  if [ -r "$inkling_key" ] && ! printf '%s\n' "$lines" | grep -q '^INKLING_API_KEY='; then
    lines=$(printf '%s\nINKLING_API_KEY=%s' "$lines" "$(tr -d '\n' < "$inkling_key")")
  fi
  json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID"
  printf '%s\n' "$lines" | while IFS= read -r line; do
    [ -n "$line" ] || continue
    k=${line%%=*}; v=${line#*=}
    v=$(printf '%s' "$v" | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/")
    bws_put "$k" "$v"
  done
}

# Keys an app has on Fly but Bitwarden lacks, read from the running machine's environment (Fly can't read secrets back)
fly_import() {
  app="$1"
  bws_access || die "import needs Bitwarden access; run \`just secrets setup\` first"
  json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID"
  env=$(fly ssh console -q -a "$app" -C printenv | tr -d '\r') || die "couldn't read the environment of $app"
  for name in $(fly secrets list -a "$app" --json | jq -r '.[] | (.Name // .name)' | sort -u); do
    case "$name" in NIMBUS_*) continue ;; esac
    # the host's copy of the PDS admin password is kept once, under the PDS's name
    k=$name; [ "$name" = LANGUID_PDS_ADMIN_PASSWORD ] && k=PDS_ADMIN_PASSWORD; [ "$name" = LANGUID_PDS_RATE_LIMIT_BYPASS_KEY ] && k=PDS_RATE_LIMIT_BYPASS_KEY
    v=$(printf '%s\n' "$env" | sed -n "s/^$name=//p" | head -n 1)
    [ -n "$v" ] || { echo "skipped $name: not in the running machine's environment" >&2; continue; }
    have=$(printf '%s' "$json" | jq -r --arg k "$k" '[.[] | select(.key == $k)][0].value // empty')
    if [ -z "$have" ]; then bws_put "$k" "$v"
    elif [ "$have" = "$v" ]; then echo "unchanged $k"
    else echo "kept $k: Bitwarden's value differs from $app's $name; the next staging replaces $app's" >&2
    fi
  done
}

set_one() {
  k="${1:?usage: secrets.sh set KEY < value}"; valid_key "$k"
  if [ -t 0 ]; then
    printf 'value for %s (input hidden): ' "$k" >&2
    stty -echo; IFS= read -r v || true; stty echo; echo >&2
  else
    v=$(cat)
  fi
  case "$v" in *"
"*) die "$k: one line only" ;; esac
  [ -n "$v" ] || die "$k: empty value"
  if bws_access; then
    json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID"
    bws_put "$k" "$v"
  else
    echo "secrets: no Bitwarden access; writing $file" >&2
    file_put "$k" "$v"; echo "set $k in $file"
  fi
}

unset_keys() {
  [ $# -gt 0 ] || die "usage: secrets.sh unset KEY ..."
  if bws_access; then
    json=$(bws_list) || die "bws couldn't list project $BWS_PROJECT_ID"
    for k in "$@"; do
      ids=$(printf '%s' "$json" | jq -r --arg k "$k" '.[] | select(.key == $k) | .id')
      if [ -z "$ids" ]; then echo "absent $k"; continue; fi
      # shellcheck disable=SC2086
      "$bws" secret delete $ids --output none >/dev/null || die "couldn't delete $k"
      echo "deleted $k"
    done
  else
    for k in "$@"; do valid_key "$k"; file_put "$k"; echo "removed $k from $file"; done
  fi
}

get_one() {
  k="${1:?usage: secrets.sh get KEY}"; valid_key "$k"
  load
  line=$(printf '%s\n' "$secrets" | grep "^$k=" | head -n 1 || true)
  [ -n "$line" ] || die "no $k in $source"
  printf '%s\n' "${line#*=}"
}

# bws from Bitwarden's GitHub releases, checked against hashes pinned here, into ~/.local/bin
install_bws() {
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) target=aarch64-apple-darwin sum=9cb1c1c6e6164d83b2e339883ba02b4cbb37188ce9a484b1ce8249443163e066 ;;
    Darwin-x86_64) target=x86_64-apple-darwin sum=6f626b3971368902af1b9847c02791a1b4666969d7561e2047681cded7997537 ;;
    Linux-x86_64) target=x86_64-unknown-linux-gnu sum=ba8233c3a4aee5d43e3c73bbd04d99e9bc5aba13bbbfd06d89b073abe732b860 ;;
    Linux-aarch64|Linux-arm64) target=aarch64-unknown-linux-gnu sum=18253757286e119d450133a87eb463bf8c1ce418ce24c834f4f250d60cba6f9e ;;
    *) die "no bws build pinned for $(uname -s) $(uname -m); install it from https://github.com/bitwarden/sdk-sm/releases" ;;
  esac
  command -v unzip >/dev/null || die "installing bws needs unzip"
  zip="bws-$target-$bws_version.zip"
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT INT TERM
  echo "downloading $zip" >&2
  curl -fsSL -o "$tmp/$zip" "https://github.com/bitwarden/sdk-sm/releases/download/bws-v$bws_version/$zip" || die "download failed"
  got=$( (sha256sum "$tmp/$zip" 2>/dev/null || shasum -a 256 "$tmp/$zip") | cut -d' ' -f1)
  [ "$got" = "$sum" ] || die "$zip checksum mismatch (got $got); not installing"
  unzip -q "$tmp/$zip" bws -d "$tmp"
  mkdir -p "$HOME/.local/bin"
  cp "$tmp/bws" "$HOME/.local/bin/bws"; chmod 755 "$HOME/.local/bin/bws"
  bws="$HOME/.local/bin/bws"
  echo "installed $("$bws" --version) at $bws" >&2
}

setup() {
  [ -x "$bws" ] || install_bws
  project="${BWS_PROJECT_ID:-$(conf_get BWS_PROJECT_ID)}"
  if [ -z "$project" ]; then
    printf 'Bitwarden Secrets Manager project id: ' >&2; read -r project
  fi
  printf '%s' "$project" | grep -Eq '^[0-9a-fA-F-]{36}$' || die "that isn't a project id (a UUID)"
  conf_set BWS_PROJECT_ID "$project"
  if [ -n "${BWS_ACCESS_TOKEN:-}" ] || [ -n "$(keyring_get)" ] || [ -n "$(conf_get BWS_ACCESS_TOKEN)" ]; then
    echo "this machine already has an access token; delete it (Keychain/keyring item languid-bws, or bws.env) to store another" >&2
  elif [ "$(uname -s)" = Darwin ]; then
    echo "paste this machine's access token at the Keychain prompt (twice):" >&2
    security add-generic-password -U -s languid-bws -a "$USER" -l "Languid bws" -w
  else
    printf "this machine's access token (input hidden): " >&2
    stty -echo; IFS= read -r token || true; stty echo; echo >&2
    [ -n "$token" ] || die "no token given"
    if command -v secret-tool >/dev/null 2>&1 && printf '%s' "$token" | secret-tool store --label='Languid bws' service languid-bws 2>/dev/null; then
      echo "stored the token in the keyring" >&2
    else
      conf_set BWS_ACCESS_TOKEN "$token"
      echo "stored the token in $conf (0600); no usable keyring here" >&2
    fi
    unset token
  fi
  bws_access || die "still no Bitwarden access; check the token and project id"
  count=$(bws_list | jq length) || die "bws couldn't list project $BWS_PROJECT_ID; check the machine account can read it"
  echo "ok: $count secrets in project $BWS_PROJECT_ID"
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
    # The service's sealing key stays out unless asked for: any languid command run with it seals the
    # local ~/.languid/state.json, and the plain `languid` CLI can't open that file again.
    [ "$k" = LANGUID_SECRET_KEY ] && [ "${LANGUID_SECRETS_SEAL_KEY:-}" != 1 ] && continue
    export "$k=$v"
  done
  unset nl rest line k v secrets
  exec "$@"
}

cmd="${1:-}"; [ $# -gt 0 ] && shift
case "$cmd" in
  setup) setup ;;
  pds|host|runner) stage "$cmd" "$@" ;;
  modal) modal_push "$@" ;;
  check) check "$@" ;;
  import) import "$@" ;;
  set) set_one "$@" ;;
  unset) unset_keys "$@" ;;
  get) get_one "$@" ;;
  run) run "$@" ;;
  names) load; echo "source: $source"; names "$secrets" ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 1 ;;
esac
