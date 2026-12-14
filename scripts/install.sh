#!/bin/sh
# Installs the languid CLI, or updates it: curl -fsSL https://languid.ai/install | sh
#
# Needs Node 22.18 or newer, curl and tar. No git, no pnpm: the code comes as a tarball, and
# the pinned pnpm runs through npx. The code goes in ~/.languid/app, a `languid` command in
# ~/.local/bin (as root: /opt/languid/app and /usr/local/bin). Running it again updates both.
# LANGUID_APP_DIR and LANGUID_BIN_DIR move them; a custom LANGUID_BIN_DIR is never added to your
# shell profile (it only prints the export line), so a test install can't take over `languid`.
# Then, on a first install from a terminal, it signs you in (LANGUID_NO_LOGIN=1 skips that).
#
# With a join code it joins this computer instead of signing in, without asking:
#   curl -fsSL https://languid.ai/install | sh -s -- --join <code> [--name <name>]
# (or LANGUID_JOIN_CODE=<code>). On a systemd server the runner becomes a service.
#
# The service fills in @SERVICE@ and @TARBALL@ when it serves this file.
set -eu

SERVICE="${LANGUID_SERVER:-@SERVICE@}"
TARBALL="${LANGUID_TARBALL:-@TARBALL@}"
RELEASE_VERSION="${LANGUID_RELEASE_VERSION:-@VERSION@}"
RELEASE_REVISION="${LANGUID_RELEASE_REVISION:-@REVISION@}"
RELEASE_SHA256="${LANGUID_RELEASE_SHA256:-@SHA256@}"
if [ "$(id -u)" = 0 ]; then
  # As root, somewhere an unprivileged runner user can read: the runner needn't run as root.
  APP="${LANGUID_APP_DIR:-/opt/languid/app}"
  BIN="${LANGUID_BIN_DIR:-/usr/local/bin}"
else
  APP="${LANGUID_APP_DIR:-$HOME/.languid/app}"
  BIN="${LANGUID_BIN_DIR:-$HOME/.local/bin}"
fi

say() { printf '%s\n' "$@"; }
fail() { printf 'languid install: %s\n' "$*" >&2; exit 1; }

# Options after `sh -s --`. The code may also come in LANGUID_JOIN_CODE, which keeps it out of `ps`.
JOIN_CODE="${LANGUID_JOIN_CODE:-}"
JOIN_NAME="${LANGUID_COMPUTER_NAME:-}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --join) [ "$#" -ge 2 ] || fail "--join needs a code"; JOIN_CODE=$2; shift 2 ;;
    --join=*) JOIN_CODE=${1#--join=}; shift ;;
    --name) [ "$#" -ge 2 ] || fail "--name needs a computer name"; JOIN_NAME=$2; shift 2 ;;
    --name=*) JOIN_NAME=${1#--name=}; shift ;;
    -h|--help) say "usage: curl -fsSL <service>/install | sh [-s -- --join <code> [--name <name>]]"; exit 0 ;;
    *) fail "unknown option: $1 (expected --join <code> or --name <name>)" ;;
  esac
done
unset LANGUID_JOIN_CODE
case "$JOIN_CODE" in
  ''|*[!A-Za-z0-9_-]*) [ -z "$JOIN_CODE" ] || fail "that join code has characters a code never has; copy it again" ;;
esac
case "$JOIN_NAME" in
  ''|*[!a-z0-9-]*) [ -z "$JOIN_NAME" ] || fail "--name: lowercase letters, digits and dashes" ;;
esac
sh_quote() {
  _sq_in=$1
  _sq_out="'"
  while :; do
    case "$_sq_in" in
      *"'"*)
        _sq_out="$_sq_out${_sq_in%%"'"*}'\\''"
        _sq_in=${_sq_in#*"'"}
        ;;
      *)
        _sq_out="$_sq_out$_sq_in'"
        break
        ;;
    esac
  done
  printf '%s' "$_sq_out"
}

[ -n "$APP" ] && [ -n "$BIN" ] || fail "install paths cannot be empty"
nl='
'
cr=$(printf '\r')
for p in "$APP" "$BIN"; do
  case "$p" in
    *"$nl"*|*"$cr"*) fail "install paths cannot contain newlines or carriage returns" ;;
  esac
done

command -v curl >/dev/null 2>&1 || fail "needs curl"
command -v tar >/dev/null 2>&1 || fail "needs tar"
command -v node >/dev/null 2>&1 || fail "needs Node 22.18 or newer: https://nodejs.org"
command -v npx >/dev/null 2>&1 || fail "needs npx, which comes with Node: https://nodejs.org"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' ||
  fail "needs Node 22.18 or newer (this is $(node --version)): https://nodejs.org"

node -e 'const [v,r,s]=process.argv.slice(1);if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v)||!/^[a-f0-9]{40}$/.test(r)||!/^[a-f0-9]{64}$/.test(s))process.exit(1)' "$RELEASE_VERSION" "$RELEASE_REVISION" "$RELEASE_SHA256" || fail "missing or invalid versioned release metadata"
mkdir -p "$(dirname "$APP")" "$BIN"
# A per-user install stays private; root's in /opt is readable by the runner's own user.
if [ "$(id -u)" = 0 ] && [ -z "${LANGUID_APP_DIR:-}" ]; then chmod 755 "$(dirname "$APP")"; else chmod 700 "$(dirname "$APP")"; fi
LOCK="$APP.install.lock"
mkdir "$LOCK" 2>/dev/null || fail "another installer is running (lock: $LOCK)"
NEW="$APP.new.$$"
OLD="$APP.old.$$"
SWAPPED=
COMMITTED=
cleanup() {
  result=$?
  trap - EXIT INT TERM
  if [ -n "$SWAPPED" ] && [ -z "$COMMITTED" ]; then
    rm -rf "$APP"
    if [ -d "$OLD" ]; then mv "$OLD" "$APP"; fi
  fi
  rm -rf "$NEW" "$NEW.tgz" "$BIN/.languid.new.$$" "$BIN/.languid-acp.new.$$"
  rmdir "$LOCK" 2>/dev/null || true
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

say "downloading languid…"
# An https download never follows a redirect to plain http.
case "$TARBALL" in https://*) PROTO="--proto =https" ;; *) PROTO= ;; esac
# shellcheck disable=SC2086
curl $PROTO -fsSL "$TARBALL" -o "$NEW.tgz" || fail "could not download $TARBALL"
node -e 'const fs=require("node:fs"),c=require("node:crypto");const [f,expected]=process.argv.slice(1);if(c.createHash("sha256").update(fs.readFileSync(f)).digest("hex")!==expected)process.exit(1)' "$NEW.tgz" "$RELEASE_SHA256" || fail "release checksum mismatch; nothing changed"
mkdir "$NEW"
tar -xzf "$NEW.tgz" -C "$NEW" --strip-components=1 || fail "could not unpack $TARBALL"
[ -f "$NEW/src/cli.ts" ] || fail "$TARBALL doesn't look like languid"

# Swap it in before installing: pnpm writes absolute paths into node_modules/.bin.
first=yes
if [ -d "$APP" ]; then first=; mv "$APP" "$OLD"; SWAPPED=yes; fi
mv "$NEW" "$APP"
SWAPPED=yes
say "installing its dependencies…"
if ! (cd "$APP" && NPM_CONFIG_UPDATE_NOTIFIER=false npx --yes "pnpm@$(node -p 'require("./package.json").packageManager.split("@")[1]')" install --frozen-lockfile --ignore-scripts --reporter=silent); then
  fail "installing dependencies failed; restoring the previous installation"
fi
node -e 'const fs=require("node:fs"),path=require("node:path");const [app,version,revision,sha256,service,binDir]=process.argv.slice(1);fs.writeFileSync(path.join(app,"client-install.json"),JSON.stringify({version,revision,sha256,service,binDir:path.resolve(binDir)})+"\n",{mode:0o600})' "$APP" "$RELEASE_VERSION" "$RELEASE_REVISION" "$RELEASE_SHA256" "$SERVICE" "$BIN"

CLI_Q=$(sh_quote "$APP/src/cli.ts")
printf '#!/bin/sh\nexec node %s "$@"\n' "$CLI_Q" > "$BIN/.languid.new.$$"
chmod +x "$BIN/.languid.new.$$"
mv "$BIN/.languid.new.$$" "$BIN/languid"
# marshell: the same command, by another name.
ln -sf languid "$BIN/marshell"
# languid-acp: `languid acp` for apps that start an agent with no arguments (Sesh). Such apps may not
# have your shell's PATH, so it names this Node, and falls back to PATH's if that one goes away.
NODE_Q=$(sh_quote "$(command -v node)")
printf '#!/bin/sh\nNODE=%s\n[ -x "$NODE" ] || NODE=node\nexec "$NODE" %s acp "$@"\n' "$NODE_Q" "$CLI_Q" > "$BIN/.languid-acp.new.$$"
chmod +x "$BIN/.languid-acp.new.$$"
mv "$BIN/.languid-acp.new.$$" "$BIN/languid-acp"
COMMITTED=yes
rm -rf "$OLD"
say "installed languid $RELEASE_VERSION: $BIN/languid (and $BIN/marshell, $BIN/languid-acp)"

# A computer set up from this install keeps running the old code until its runner restarts.
if [ -z "$first" ]; then
  if [ "$(uname)" = Darwin ]; then
    # Languid.app runs the runners set up with it; restarting it restarts them all.
    if grep -qsF -- "$APP/src/cli.ts" "$HOME/Library/Application Support/Languid/runners/"*.json &&
      launchctl kickstart -k "gui/$(id -u)/ai.languid.app" >/dev/null 2>&1; then
      say "restarted Languid.app's runners"
    fi
    for label in $(launchctl list 2>/dev/null | awk '$3 ~ /^ai\.languid\.runner/ { print $3 }'); do
      launchctl print "gui/$(id -u)/$label" 2>/dev/null | grep -qF -- "$APP/src/cli.ts" &&
        launchctl kickstart -k "gui/$(id -u)/$label" >/dev/null 2>&1 && say "restarted this computer's runner ($label)"
    done
  elif command -v systemctl >/dev/null 2>&1; then
    for unit in $(systemctl --user list-units --plain --no-legend 'languid-runner*' 2>/dev/null | awk '{ print $1 }'); do
      systemctl --user cat "$unit" 2>/dev/null | grep -qF -- "$APP/src/cli.ts" &&
        systemctl --user restart "$unit" && say "restarted this computer's runner ($unit)"
    done
    # A server's system service (installed by a join as root).
    if [ "$(id -u)" = 0 ]; then
      for unit in $(systemctl list-units --plain --no-legend 'languid-runner*' 2>/dev/null | awk '{ print $1 }'); do
        systemctl cat "$unit" 2>/dev/null | grep -qF -- "$APP/src/cli.ts" &&
          systemctl restart "$unit" && say "restarted this computer's runner ($unit)"
      done
    fi
    # The tray (src/tray.ts) runs the old code until it restarts too.
    if pkill -f "$APP/src/cli.ts computer tray" 2>/dev/null && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
      sleep 1
      log="${XDG_STATE_HOME:-$HOME/.local/state}/languid/tray.log"
      mkdir -p "$(dirname "$log")"
      (cd && nohup node "$APP/src/cli.ts" computer tray >>"$log" 2>&1 &) && say "restarted the Languid tray"
    fi
  fi
fi

# Put ~/.local/bin on PATH for new shells, once. Only the default: a LANGUID_BIN_DIR the caller chose
# (a test install, say) never goes in their shell profile, where it would shadow the real `languid`.
BIN_Q=$(sh_quote "$BIN")
case ":$PATH:" in
  *":$BIN:"*) onpath=yes ;;
  *)
    onpath=
    if [ -n "${LANGUID_BIN_DIR:-}" ]; then
      say "$BIN is not on PATH; to use it there, add this to your shell profile: export PATH=$BIN_Q:\"\$PATH\""
    else
      case "${SHELL:-}" in
        */zsh) rc="$HOME/.zshrc" ;;
        */bash) [ "$(uname)" = Darwin ] && rc="$HOME/.bash_profile" || rc="$HOME/.bashrc" ;;
        *) rc="$HOME/.profile" ;;
      esac
      line="export PATH=$BIN_Q:\"\$PATH\"  # languid"
      if ! grep -qsF -- "$line" "$rc"; then
        printf '\n%s\n' "$line" >> "$rc"
        say "added $BIN to PATH in $rc"
      fi
    fi
    ;;
esac

newshell=
if [ -z "$onpath" ]; then
  if [ -n "${LANGUID_BIN_DIR:-}" ]; then newshell="run: export PATH=$BIN_Q:\"\$PATH\", then "
  else newshell="open a new terminal (or run: export PATH=$BIN_Q:\"\$PATH\"), then "; fi
fi
if [ -n "$JOIN_CODE" ]; then
  # Join instead of signing in. --yes: this one-liner is the owner's go-ahead. The code goes in the
  # environment, never on a command line. stdin is the rest of this script when piped, so not theirs.
  say "" "joining this computer to ${SERVICE}…"
  # Without a systemd service the runner stays in the foreground; another install mustn't wait on it.
  rmdir "$LOCK" 2>/dev/null || true
  # A self-hosted service on a plain http:// network address (LANGUID_COMPUTERS_URL) is the operator's choice.
  INSECURE=""
  case $SERVICE in http://*) INSECURE="--insecure-http" ;; esac
  if [ -n "$JOIN_NAME" ]; then
    LANGUID_JOIN_CODE=$JOIN_CODE "$BIN/languid" computer join "$SERVICE" --yes $INSECURE --name "$JOIN_NAME" </dev/null || fail "joining failed; the error is above"
  else
    LANGUID_JOIN_CODE=$JOIN_CODE "$BIN/languid" computer join "$SERVICE" --yes $INSECURE </dev/null || fail "joining failed; the error is above"
  fi
elif [ -z "$first" ]; then
  say "updated"
elif [ -z "${LANGUID_NO_LOGIN:-}" ] && [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
  say ""
  if "$BIN/languid" login --url "$SERVICE" </dev/tty; then
    say "" "${newshell}run: languid"
  else
    say "" "${newshell}sign in with: languid login"
  fi
else
  say "" "${newshell}sign in with: languid login"
fi
