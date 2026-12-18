#!/bin/bash
# ============================================================
# build-a11y-helper.sh — Compile universal (arm64+x64) a11y-tree
# ------------------------------------------------------------
# Produces a Universal Binary so ONE build works on all Macs.
# Also applies the stable code-signing identifier so TCC
# Accessibility grants survive relaunches (see
# scripts/fix-macos-permissions.sh for the full rationale).
#
# Usage:  npm run build:helper
# Output: src/tools/a11y-helper/a11y-tree  (universal Mach-O)
# ============================================================
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
HELPER_DIR="$DIR/src/tools/a11y-helper"
SRC="$HELPER_DIR/a11y-tree.swift"
OUT="$HELPER_DIR/a11y-tree"
HELPER_ID="com.yoyai.app.a11y-tree"
MIN_MACOS="11.0"

if [ ! -f "$SRC" ]; then
  echo "ERROR: $SRC not found" >&2
  exit 1
fi

cd "$HELPER_DIR"
echo "== Building a11y-tree universal binary =="

# Compile each slice explicitly (host swiftc default target may differ)
swiftc -O -whole-module-optimization \
  -target "arm64-apple-macos${MIN_MACOS}" \
  -o a11y-tree.arm64 "$SRC"

swiftc -O -whole-module-optimization \
  -target "x86_64-apple-macos${MIN_MACOS}" \
  -o a11y-tree.x86_64 "$SRC"

# Merge into a single universal binary
lipo -create -output a11y-tree.universal a11y-tree.arm64 a11y-tree.x86_64

# Replace the dev binary in place (bridge finds it here in dev mode)
mv a11y-tree.universal "$OUT"
rm -f a11y-tree.arm64 a11y-tree.x86_64
chmod +x "$OUT"

# Stable identifier + hardened runtime -> TCC grants keyed to this
# identity survive re-signs as long as binary content is unchanged.
codesign --force -s - --identifier "$HELPER_ID" --options runtime "$OUT" 2>/dev/null \
  || echo "  WARN: codesign failed (continuing — afterPack will retry)"

echo "== Built =="
file "$OUT"
"$OUT" --version
echo "OK: universal helper at $OUT"
