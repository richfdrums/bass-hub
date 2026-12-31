#!/bin/bash
# Builds BHW.app from bhw.applescript: an app with no window and no Dock icon.
# Usage: launcher/build.sh [folder]   (default: launcher/build)
# Then copy BHW.app to /Applications so Alfred and Spotlight find "bhw".
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
dest="${1:-$here/build}"
app="$dest/BHW.app"
plist="$app/Contents/Info.plist"

mkdir -p "$dest"
rm -rf "$app"
osacompile -o "$app" "$here/bhw.applescript"

set_key() { /usr/libexec/PlistBuddy -c "Set :$1 $2" "$plist" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$1 ${3:-string} $2" "$plist"; }
set_key LSUIElement true bool
set_key CFBundleName "BHW"
set_key CFBundleIdentifier "com.richfredericks.basshub.bhw"
set_key NSAppleEventsUsageDescription "BHW reads the address of the page you are on in Chrome or Safari, to add it to your Bass Hub wishlist."

# The edits above change the bundle, so sign it again (ad hoc, no account needed).
codesign --force --deep --sign - "$app"
echo "Built $app"
