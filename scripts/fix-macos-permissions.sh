#!/bin/bash
# ============================================================
# fix-macos-permissions.sh — YOY macOS Permission Identity Fix
# ------------------------------------------------------------
# WHY: macOS 15+ TCC does not persist Accessibility/Automation
# grants for adhoc-signed processes whose identity is unstable
# or mismatched. This script gives every YOY component a STABLE
# code-signature identity so grants survive relaunches.
#
# SAFE: re-signing the SAME binary with the SAME identifier
# produces the SAME cdhash -> existing TCC grants are preserved.
# It does NOT recompile anything.
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SOURCE_DIR="${1:-$(dirname "$SCRIPT_DIR")}"
HELPER="$SOURCE_DIR/src/tools/a11y-helper/a11y-tree"
APP="/Applications/yoyai.app"
HELPER_ID="com.yoyai.app.a11y-tree"
APP_ID="com.yoyai.app"

echo "== YOY macOS permission identity fix =="

# --- 1. Helper: stable identifier + hardened runtime ---
if [ -f "$HELPER" ]; then
  BEFORE=$(codesign -dv --verbose=4 "$HELPER" 2>&1 | grep CandidateCDHash | head -1)
  codesign --force -s - --identifier "$HELPER_ID" --options runtime "$HELPER" 2>/dev/null
  AFTER=$(codesign -dv --verbose=4 "$HELPER" 2>&1 | grep CandidateCDHash | head -1)
  echo "helper  : $HELPER_ID"
  if [ "$BEFORE" = "$AFTER" ]; then
    echo "  cdhash unchanged -> existing Accessibility grant PRESERVED"
  else
    echo "  cdhash changed -> grant will need one re-grant (only if content changed)"
  fi
else
  echo "helper  : NOT FOUND at $HELPER"
fi

# --- 2. Packaged app: fix signature identifier mismatch ---
#    (Info.plist says com.yoyai.app but signature says 'Electron')
if [ -d "$APP" ]; then
  SIG_ID=$(codesign -dv "$APP" 2>&1 | grep "^Identifier=" | cut -d= -f2)
  echo "app     : $APP (signature identifier: $SIG_ID)"
  if [ "$SIG_ID" != "$APP_ID" ]; then
    echo "  fixing signature identifier -> $APP_ID"
    codesign --force -s - --identifier "$APP_ID" "$APP" 2>/dev/null || \
      echo "  WARN: could not re-sign app (run with sudo if needed)"
  else
    echo "  signature identifier already correct"
  fi
else
  echo "app     : not installed at $APP (skipping)"
fi

# --- 3. Bundle helper INSIDE packaged app so it uses one identity ---
if [ -d "$APP" ] && [ -f "$HELPER" ]; then
  DEST="$APP/Contents/Resources/a11y-helper"
  if [ ! -f "$DEST/a11y-tree" ] || ! cmp -s "$HELPER" "$DEST/a11y-tree"; then
    mkdir -p "$DEST"
    cp "$HELPER" "$DEST/a11y-tree"
    chmod +x "$DEST/a11y-tree"
    codesign --force -s - --identifier "$HELPER_ID" --options runtime "$DEST/a11y-tree" 2>/dev/null
    codesign --force -s - --identifier "$APP_ID" "$APP" 2>/dev/null || \
      echo "  WARN: re-sign app after bundling failed (sudo may be needed)"
    echo "bundled : helper copied into packaged app Resources"
  else
    echo "bundled : helper already up-to-date in packaged app"
  fi
fi

echo ""
echo "== Done. Grants now keyed to stable identities. =="
echo "Next: run 'npm run permissions' once to verify all grants are live."
