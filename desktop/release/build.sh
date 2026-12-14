#!/bin/bash
# Runs inside desktop/release/Dockerfile: builds the Linux and Windows release archives of the desktop
# app from /src (the desktop/ folder, read-only; the fonts it embeds come from /fonts, the repo's src/fonts) into /out. scripts/desktop-release.sh starts it.
set -euo pipefail
version=$(sed -n 's/^version = "\(.*\)"/\1/p' /src/Cargo.toml | head -1)
export CARGO_TARGET_DIR=/target
work=$(mktemp -d)
mkdir -p "$work/desktop"
cp -a /src/{Cargo.toml,Cargo.lock,rust-toolchain.toml,src,release,assets} "$work/desktop/"
mkdir -p "$work/src" && cp -a /fonts "$work/src/fonts"
cd "$work/desktop"
cargo fetch --locked

# GPUI's Direct3D 11 renderer embeds shaders compiled by fxc.exe, which only runs on Windows: compile
# them here with the fxc.exe in Microsoft's Windows SDK package, under Wine, with the flags GPUI's own
# build uses for a release (gpui_renderer_d3d11 build.rs), and hand them to the build as GPUI_SHADERS_DIR.
sdk_version=10.0.28000.3231
sdk_sha256=bd4d044d4ebde9841fcb89572f803ecf617f13740c433a87a5c1bab6e275fece
sdk=/cache/microsoft.windows.sdk.cpp.$sdk_version.nupkg
if ! echo "$sdk_sha256  $sdk" | sha256sum -c --status 2>/dev/null; then
  curl -fsSL -o "$sdk.part" "https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.cpp/$sdk_version/microsoft.windows.sdk.cpp.$sdk_version.nupkg"
  echo "$sdk_sha256  $sdk.part" | sha256sum -c --status || { echo "build.sh: the Windows SDK package's checksum doesn't match" >&2; exit 1; }
  mv "$sdk.part" "$sdk"
fi
fxc_dir="$work/fxc"
mkdir -p "$fxc_dir"
unzip -q -j "$sdk" "c/bin/${sdk_version%.*}.0/x64/fxc.exe" "c/bin/${sdk_version%.*}.0/x64/d3dcompiler_47.dll" -d "$fxc_dir"
hlsl=$(ls -d "${CARGO_HOME:-/usr/local/cargo}"/registry/src/*/gpui_renderer_d3d11-*/src/shaders.hlsl | head -1)
[ -f "$hlsl" ] || { echo "build.sh: no gpui_renderer_d3d11 shaders.hlsl in the cargo registry" >&2; exit 1; }
shaders="$work/shaders"
mkdir -p "$shaders"
cp "$hlsl" "$fxc_dir/shaders.hlsl"
wineboot -i >/dev/null 2>&1 || true
for module in quad opaque_quad shadow path_tile underline monochrome_sprite subpixel_sprite polychrome_sprite; do
  for stage in vertex:vs fragment:ps; do
    entry="${module}_${stage%%:*}" suffix="${stage##*:}"
    (cd "$fxc_dir" && wine64 fxc.exe /nologo /T "${suffix}_4_1" /E "$entry" /Fo "${module}_${suffix}.cso" /O3 shaders.hlsl >/dev/null)
    [ -s "$fxc_dir/${module}_${suffix}.cso" ] || { echo "build.sh: fxc made no ${module}_${suffix}.cso" >&2; exit 1; }
    mv "$fxc_dir/${module}_${suffix}.cso" "$shaders/"
  done
done
export GPUI_SHADERS_DIR="$shaders"

echo "building Linux $version"
cargo build --release --locked
echo "building Windows $version"
cargo build --release --locked --target x86_64-pc-windows-gnu

notes="$work/notes"
mkdir -p "$notes/linux/languid-desktop-$version" "$notes/windows/Languid-$version"
cp /target/release/languid-desktop "$notes/linux/languid-desktop-$version/"
cp /src/assets/icon-1024.png "$notes/linux/languid-desktop-$version/languid.png"
x86_64-w64-mingw32-strip "/target/x86_64-pc-windows-gnu/release/languid-desktop.exe" -o "$notes/windows/Languid-$version/Languid.exe"
tar -C "$notes/linux" -czf "/out/languid-desktop-$version-linux-x86_64.tar.gz" "languid-desktop-$version"
(cd "$notes/windows" && zip -qr "/out/languid-desktop-$version-windows-x86_64.zip" "Languid-$version")
chown "${OUT_UID:-0}:${OUT_GID:-0}" /out/languid-desktop-"$version"-*
ls -l /out
