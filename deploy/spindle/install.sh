#!/bin/sh
# Installs or updates languid's own Tangled spindle (CI runner) on a Linux box with Docker, as user systemd units.
# Needs: Docker (user in the docker group), loginctl linger for the user, gcc and make, and `just secrets` working.
#   deploy/spindle/install.sh            build what's missing, write config, (re)start the units
#   deploy/spindle/install.sh --rebuild  also rebuild the spindle from the latest Tangled source
# The runbook (docs/context/runbook.md, "Own spindle") says where it runs and how to fall back to the shared one.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
src="$HOME/src"; conf="$HOME/.config/spindle"; data="$HOME/.local/share/spindle"; bin="$HOME/.local/bin"
git_version=2.54.0; curl_headers=8.5.0
mkdir -p "$src" "$conf" "$data/repos" "$data/logs" "$data/hydrant" "$data/cache" "$data/artifacts" "$bin" "$HOME/.config/systemd/user"
chmod 700 "$conf" "$data"

# The spindle: Tangled ships no image or binary, only a Nix flake. Build its static binary in a nix container.
if [ ! -x "$bin/spindle" ] || [ "${1:-}" = --rebuild ]; then
  if [ -d "$src/tangled-core/.git" ]; then git -C "$src/tangled-core" reset -q --hard && git -C "$src/tangled-core" pull -q --ff-only
  else git clone -q --depth 1 https://tangled.org/tangled.org/core "$src/tangled-core"; fi
  # Our patches (deploy/spindle/patches): staged, since the flake builds what git tracks.
  for p in "$here"/patches/*.patch; do
    git -C "$src/tangled-core" apply --index "$p" || { echo "spindle: $p no longer applies to Tangled's source; update it" >&2; exit 1; }
  done
  mkdir -p "$src/spindle-build"
  docker volume create spindle-nix >/dev/null
  docker run --rm -v spindle-nix:/nix -v "$src/tangled-core:/src:ro" -v "$src/spindle-build:/out" nixos/nix:latest sh -c '
    git config --global --add safe.directory /src
    p=$(nix --extra-experimental-features "nix-command flakes" build --accept-flake-config --no-link --print-out-paths "git+file:///src#pkgsStatic-spindle")
    cp -L "$p/bin/spindle" /out/spindle && chown 1000:1000 /out/spindle'
  install -m 755 "$src/spindle-build/spindle" "$bin/spindle"
fi

# git >= 2.49 (the spindle refuses older). Built against the system libcurl; only curl's headers are downloaded.
if ! "$HOME/.local/opt/spindle-git/bin/git" --version 2>/dev/null | grep -q "$git_version"; then
  mkdir -p "$src/gitsrc" && cd "$src/gitsrc"
  curl -sSfL "https://github.com/git/git/archive/refs/tags/v$git_version.tar.gz" | tar xz
  curl -sSfL "https://curl.se/download/curl-$curl_headers.tar.xz" | tar xJ "curl-$curl_headers/include"
  cd "git-$git_version"
  make -j"$(nproc)" prefix="$HOME/.local/opt/spindle-git" NO_GETTEXT=1 NO_TCLTK=1 NO_PERL=1 NO_PYTHON=1 NO_EXPAT=1 \
    CURL_CONFIG=/bin/false CURL_CFLAGS="-I$src/gitsrc/curl-$curl_headers/include" CURL_LDFLAGS=-lcurl install >/dev/null
  cd "$repo"
fi

# The signing key is the spindle's identity (did:web:spindle.languid.ai). Bitwarden keeps the only other copy.
if [ ! -s "$conf/spindle-key.pem" ]; then
  (umask 077; "$repo/deploy/secrets.sh" get SPINDLE_SIGNING_KEY_PEM_B64 | base64 -d > "$conf/spindle-key.pem")
fi
[ -s "$conf/tunnel.token" ] || echo "no tunnel token yet: run  just secrets run -- deploy/spindle/tunnel-setup.sh" >&2

sed "s|\$HOME|$HOME|g" "$here/spindle.env.example" > "$conf/spindle.env"; chmod 600 "$conf/spindle.env"
install -m 755 "$here/spindle-cpucap.sh" "$bin/spindle-cpucap"
cp "$here/spindle.service" "$here/spindle-cpucap.service" "$here/spindle-tunnel.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable spindle.service spindle-cpucap.service spindle-tunnel.service
systemctl --user restart spindle.service spindle-cpucap.service
[ -s "$conf/tunnel.token" ] && systemctl --user restart spindle-tunnel.service
sleep 5; curl -sf http://127.0.0.1:6555/_health && echo
