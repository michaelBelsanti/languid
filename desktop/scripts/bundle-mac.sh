#!/bin/sh
# Build Languid.app (experimental desktop client) on a Mac: a release build, wrapped in an app
# bundle with its icon, so macOS shows it in the Dock and delivers its notifications (it delivers
# them only from a bundle). Unsigned: the first open needs right-click, Open.
#
#   cd desktop && scripts/bundle-mac.sh && open "target/Languid Desktop.app"
set -eu
cd "$(dirname "$0")/.."
[ "$(uname)" = Darwin ] || { echo "bundle-mac.sh runs on macOS" >&2; exit 1; }

cargo build --locked --release
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
app="target/Languid Desktop.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/release/languid-desktop "$app/Contents/MacOS/languid-desktop"

# The icon, at every size macOS asks for.
set_dir=$(mktemp -d)/Languid.iconset
mkdir -p "$set_dir"
for s in 16 32 128 256 512; do
  sips -z $s $s assets/icon-1024.png --out "$set_dir/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) assets/icon-1024.png --out "$set_dir/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$set_dir" -o "$app/Contents/Resources/Languid.icns"
rm -rf "$(dirname "$set_dir")"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>ai.languid.desktop</string>
  <key>CFBundleName</key><string>Languid</string>
  <key>CFBundleDisplayName</key><string>Languid</string>
  <key>CFBundleExecutable</key><string>languid-desktop</string>
  <key>CFBundleIconFile</key><string>Languid</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSMicrophoneUsageDescription</key><string>Dictate a draft. When you finish, Languid sends the recording to your Languid service for transcription.</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
</dict>
</plist>
PLIST

# This checks the bundle seal. The separate release signature authenticates the publisher.
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
echo "built $app"
