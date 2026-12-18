#!/usr/bin/env bash
# YOY AI — Dev setup: copy shared dev API keys to local config
# Usage: npm run setup-dev  (or bash scripts/setup-dev.sh)

set -e

SRC="$(dirname "$0")/../build-configs/dev-config.json"
DEST="$HOME/Library/Application Support/yoyai/config.json"

if [ ! -f "$SRC" ]; then
  echo "❌ dev-config.json not found at $SRC"
  exit 1
fi

mkdir -p "$(dirname "$DEST")"

if [ -f "$DEST" ]; then
  echo "⚠️  Existing config found — backing up to config.json.bak"
  cp "$DEST" "${DEST}.bak"
fi

cp "$SRC" "$DEST"
echo "✅ Dev config copied to: $DEST"
echo "   Launch YOY normally — all dev API keys are ready."
