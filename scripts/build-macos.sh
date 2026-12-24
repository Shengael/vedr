#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
export CARGO_HOME="${CARGO_HOME:-$root/.vedr-cache/cargo}"

version=$(/usr/bin/plutil -extract version raw src-tauri/tauri.conf.json)
mode="prod"
case "${1:-}" in
  prod|dev|debug)
    mode="$1"
    shift
    ;;
esac

case "$mode" in
  prod)
    cargo build --release --locked --manifest-path src-tauri/Cargo.toml "$@"
    binary="src-tauri/target/release/vedr"
    app_name="Vedr"
    bundle_id="app.vedr.client"
    bundle="$root/dist/Vedr.app"
    ;;
  dev)
    cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features dev-env "$@"
    binary="src-tauri/target/release/vedr"
    app_name="Vedr Dev"
    bundle_id="app.vedr.client.dev"
    bundle="$root/dist/Vedr Dev.app"
    ;;
  debug)
    cargo build --locked --manifest-path src-tauri/Cargo.toml --features dev-env "$@"
    binary="src-tauri/target/debug/vedr"
    app_name="Vedr Debug"
    bundle_id="app.vedr.client.dev"
    bundle="$root/dist/Vedr Debug.app"
    ;;
esac

mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
install -m 755 "$binary" "$bundle/Contents/MacOS/Vedr"
install -m 644 src-tauri/icons/icon.icns "$bundle/Contents/Resources/Vedr.icns"
cat > "$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>fr</string>
  <key>CFBundleExecutable</key><string>Vedr</string>
  <key>CFBundleIconFile</key><string>Vedr</string>
  <key>CFBundleIdentifier</key><string>${bundle_id}</string>
  <key>CFBundleName</key><string>${app_name}</string>
  <key>CFBundleDisplayName</key><string>${app_name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
/usr/bin/plutil -lint "$bundle/Contents/Info.plist"
/usr/bin/codesign --force --sign - "$bundle"
/usr/bin/codesign --verify --strict "$bundle"
printf '%s\n' "$bundle"
