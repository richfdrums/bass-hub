#!/bin/sh
# Packages the Mac app signed with this Mac's "Apple Development" identity, so
# macOS lets it into the iCloud folder. Needs that identity in the login
# keychain. The identity is looked up by its SHA-1 hash, so no name or email is
# printed or stored. Without it, use plain `npm run package` (ad hoc signed, no sync).
set -e
cd "$(dirname "$0")/.."
HASH="$(security find-identity -v -p codesigning | grep 'Apple Development' | head -1 | awk '{print $2}')"
if [ -z "$HASH" ]; then
  echo "No 'Apple Development' code-signing identity in the keychain; build with 'npm run package' instead." >&2
  exit 1
fi
BASSHUB_SIGN_IDENTITY="$HASH" npm run package
