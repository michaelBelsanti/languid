#!/bin/sh
# The signed Android app (android/): just android-release [--publish]
# Builds app-release.apk signed with Languid's release key (ANDROID_KEYSTORE_B64 and ANDROID_KEYSTORE_PASSWORD
# from the secrets source; the key never touches the repo) and checks the signature. --publish, only from a clean
# checkout at origin/main, puts it on the host's volume, where /android/languid.apk serves it.
set -eu
die() { echo "android-release: $*" >&2; exit 1; }
root=$(git rev-parse --show-toplevel)
cd "$root"
publish=
case "${1:-}" in --publish) publish=1 ;; "") ;; *) die "usage: just android-release [--publish]" ;; esac
app=${LANGUID_HOST_APP:-languid-nimbus}
remote=/data/nimbus/downloads

if [ -n "$publish" ]; then
  git fetch -q origin main
  [ -z "$(git status --porcelain)" ] || die "the checkout has changes; publish from a fresh worktree of origin/main"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "HEAD isn't origin/main; push, then publish from a fresh worktree of origin/main"
fi

export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}"
sdk="${ANDROID_HOME:-$(sed -n 's/^sdk\.dir=//p' android/local.properties 2>/dev/null || true)}"
[ -n "$sdk" ] || sdk=/opt/homebrew/share/android-commandlinetools
[ -d "$sdk" ] || die "no Android SDK at $sdk (set ANDROID_HOME or sdk.dir in android/local.properties)"
export ANDROID_HOME="$sdk"
apksigner=$(ls -d "$sdk"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)
[ -n "$apksigner" ] || die "no apksigner in $sdk/build-tools"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
umask 077
deploy/secrets.sh get ANDROID_KEYSTORE_B64 | base64 --decode > "$tmp/release.p12" || die "ANDROID_KEYSTORE_B64 isn't in the secrets source"
[ -s "$tmp/release.p12" ] || die "ANDROID_KEYSTORE_B64 is empty"
ANDROID_KEYSTORE_PASSWORD=$(deploy/secrets.sh get ANDROID_KEYSTORE_PASSWORD) || die "ANDROID_KEYSTORE_PASSWORD isn't in the secrets source"
export ANDROID_KEYSTORE_FILE="$tmp/release.p12" ANDROID_KEYSTORE_PASSWORD

(cd android && ./gradlew -q --no-configuration-cache assembleRelease)
apk=android/app/build/outputs/apk/release/app-release.apk
[ -f "$apk" ] || die "the build left no $apk"
"$apksigner" verify --print-certs "$apk" | grep -E 'Signer #1 certificate (DN|SHA-256)'
version=$(sed -n 's/.*versionName = "\(.*\)".*/\1/p' android/app/build.gradle.kts)
echo "built $apk ($version, $(wc -c < "$apk" | tr -d ' ') bytes)"
[ -n "$publish" ] || exit 0

# sftp never overwrites: upload under a new name, then move it over the served one in one step.
name="languid-$version-$(git rev-parse --short HEAD)-$$.apk"
fly ssh console -a "$app" -C "mkdir -p $remote" >/dev/null
fly ssh sftp put -a "$app" "$apk" "$remote/$name" >/dev/null
fly ssh console -a "$app" -C "mv -f $remote/$name $remote/languid.apk" >/dev/null
size=$(curl -fsSI https://languid.ai/android/languid.apk | tr -d '\r' | sed -n 's/^content-length: //Ip')
[ "$size" = "$(wc -c < "$apk" | tr -d ' ')" ] || die "https://languid.ai/android/languid.apk answers $size bytes, not the new APK's"
echo "published https://languid.ai/android/languid.apk ($version)"
