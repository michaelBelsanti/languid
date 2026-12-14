#!/bin/sh
# The desktop app's release builds (desktop/): just desktop-release [--linux-windows] [--publish]
# On Linux it builds Linux and Windows in Docker (desktop/release/Dockerfile and build.sh); on a Mac it
# builds the Mac app (desktop/scripts/bundle-mac.sh) and zips it. Archives go to desktop/target/release-dist.
# --publish, only from a clean checkout at origin/main, puts them and a manifest per platform on the host's
# volume (LANGUID_HOME/downloads/desktop), where /desktop/download/<platform> and /desktop/release.json
# (src/desktop-release.ts) serve them. Bump the version in desktop/Cargo.toml first: a platform's
# published version never changes, and the app offers an update when the host's is newer.
set -eu
die() { echo "desktop-release: $*" >&2; exit 1; }
root=$(git rev-parse --show-toplevel)
cd "$root"
publish=
target=$(uname)
for arg in "$@"; do
  case "$arg" in
    --linux-windows) target=Linux ;;
    --publish) publish=1 ;;
    *) die "usage: just desktop-release [--linux-windows] [--publish]" ;;
  esac
done
app=${LANGUID_HOST_APP:-languid-nimbus}
origin=${LANGUID_ORIGIN:-https://languid.ai}
remote=/data/nimbus/downloads/desktop

check_main() {
  git fetch -q origin main
  [ -z "$(git status --porcelain)" ] || die "the checkout has changes; publish from a fresh worktree of origin/main"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "HEAD isn't origin/main; push, then publish from a fresh worktree of origin/main"
}
if [ -n "$publish" ]; then check_main; fi

version=$(sed -n 's/^version = "\(.*\)"/\1/p' desktop/Cargo.toml | head -1)
echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die "desktop/Cargo.toml has no plain x.y.z version"
dist=desktop/target/release-dist
mkdir -p "$dist"

case "$target" in
  Darwin)
    [ "$(uname -m)" = arm64 ] || die "the Mac build is for Apple silicon; build it on an arm64 Mac"
    desktop/scripts/bundle-mac.sh
    stage=$(mktemp -d)
    trap 'rm -rf "$stage"' EXIT INT TERM
    cp -R "desktop/target/Languid Desktop.app" "$stage/Languid.app"
    rm -f "$dist/languid-desktop-$version-macos-arm64.zip"
    ditto -c -k --keepParent "$stage/Languid.app" "$dist/languid-desktop-$version-macos-arm64.zip"
    platforms=macos
    ;;
  Linux)
    command -v docker >/dev/null || die "the Linux and Windows builds need Docker"
    # The Linux archive is x86_64 even when the Docker host is an Apple silicon Mac.
    docker build --platform linux/amd64 -q -t languid-desktop-release -f desktop/release/Dockerfile desktop >/dev/null
    # The cargo registry, build output and the Windows SDK package stay in volumes between releases.
    docker run --platform linux/amd64 --rm \
      -v "$root/desktop:/src:ro" -v "$root/src/fonts:/fonts:ro" -v "$root/$dist:/out" \
      -v languid-desktop-cargo:/usr/local/cargo/registry -v languid-desktop-target:/target -v languid-desktop-cache:/cache \
      -e OUT_UID="$(id -u)" -e OUT_GID="$(id -g)" \
      languid-desktop-release bash /src/release/build.sh
    platforms="linux windows"
    ;;
  *) die "build on Linux (Linux and Windows) or a Mac (macOS)" ;;
esac

file_of() {
  case "$1" in
    windows) echo "languid-desktop-$version-windows-x86_64.zip" ;;
    macos) echo "languid-desktop-$version-macos-arm64.zip" ;;
    linux) echo "languid-desktop-$version-linux-x86_64.tar.gz" ;;
  esac
}
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
for p in $platforms; do
  f="$dist/$(file_of "$p")"
  [ -s "$f" ] || die "the build left no $f"
  echo "built $f ($(wc -c < "$f" | tr -d ' ') bytes)"
done
[ -n "$publish" ] || exit 0

# Cross-builds under emulation can take long enough for main to move.
check_main
commit=$(git rev-parse HEAD)
fly ssh console -a "$app" -C "mkdir -p $remote" >/dev/null
for p in $platforms; do
  name=$(file_of "$p")
  f="$dist/$name"
  # A version is published once: if the host has this file already, keep it and move on.
  if fly ssh console -a "$app" -C "test -e $remote/$name" >/dev/null 2>&1; then
    echo "$name is already on the host; bump desktop/Cargo.toml to publish a new build"
    continue
  fi
  manifest=$(mktemp)
  printf '{"version":"%s","file":"%s","sha256":"%s","commit":"%s","publishedAt":"%s"}\n' \
    "$version" "$name" "$(sha "$f")" "$commit" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$manifest"
  # sftp never overwrites: upload under new names, then move the manifest over the served one last.
  fly ssh sftp put -a "$app" "$f" "$remote/$name.$$" >/dev/null
  fly ssh sftp put -a "$app" "$manifest" "$remote/$p.json.$$" >/dev/null
  fly ssh console -a "$app" -C "sh -c 'mv -f $remote/$name.$$ $remote/$name && mv -f $remote/$p.json.$$ $remote/$p.json'" >/dev/null
  rm -f "$manifest"
  size=$(curl -fsSI "$origin/desktop/files/$name" | tr -d '\r' | sed -n 's/^content-length: //Ip')
  [ "$size" = "$(wc -c < "$f" | tr -d ' ')" ] || die "$origin/desktop/files/$name answers $size bytes, not the build's"
  echo "published $origin/desktop/download/$p ($version)"
done
