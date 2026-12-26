#!/usr/bin/env bash
set -euo pipefail

dmg=$1
hdiutil verify "$dmg"
mount_point=$(mktemp -d)
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount_point" "$dmg"
trap 'hdiutil detach "$mount_point" && rmdir "$mount_point"' EXIT

# Verify what users actually install, after packaging the disk image.
app="$mount_point/Tempus Ring.app"
codesign --verify --deep --strict --verbose=2 "$app"
executable=$(plutil -extract CFBundleExecutable raw -o - "$app/Contents/Info.plist")
actual_arch=$(lipo -archs "$app/Contents/MacOS/$executable")
echo "Application architecture: $actual_arch"
if [[ "$actual_arch" != "$2" ]]; then
  echo "Expected architecture $2, found $actual_arch" >&2
  exit 1
fi
