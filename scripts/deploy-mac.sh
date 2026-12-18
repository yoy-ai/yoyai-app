#!/bin/bash
# deploy-mac.sh — YOY build + deploy for macOS
# Deploys to /Applications/yoyai.app and relaunches the standard app.
# Charles HQ is NOT auto-started — it is a dev-only tool started manually when needed.

set -e
SOURCE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
STANDARD_APP="/Applications/yoyai.app"
STANDARD_BUILD="$SOURCE_DIR/dist/mac-arm64/YOY AI.app"

echo "🔨 Building YOY AI..."
cd "$SOURCE_DIR"
# Regenerate third-party licence notices BEFORE packaging so the shipped
# app can never contain a stale THIRD-PARTY-NOTICES.txt (GPL/LGPL compliance).
npm run prepare:notices
npx electron-builder --mac --dir 2>&1 | grep -E "packaging|error" | tail -3

echo ""
echo "📦 Deploying to $STANDARD_APP..."

# Kill ONLY the standard packaged app (not Charles HQ if it happens to be running)
pkill -f "YOY AI.app/Contents/MacOS/YOY AI" 2>/dev/null || true
sleep 2

rm -rf "$STANDARD_APP"
cp -R "$STANDARD_BUILD" "$STANDARD_APP"
echo "  ✅ Deployed $(cd "$SOURCE_DIR" && git rev-parse --short HEAD)"

# Relaunch standard app
echo "  → Relaunching YOY AI..."
open "$STANDARD_APP"
sleep 5

echo ""
echo "📊 Verify:"
ps aux | grep "YOY AI.app" | grep -v "grep\|Helper\|GPU\|Renderer" | awk '{print "  ✅ Running: "$11}' | head -2

echo ""
echo "✅ Done. Standard YOY is running."
echo ""
echo "ℹ️  Charles HQ: start manually only when needed for dev testing."
echo "   Start:  launchctl load ~/Library/LaunchAgents/com.yoy.charles-hq.plist"
echo "   Stop:   launchctl unload ~/Library/LaunchAgents/com.yoy.charles-hq.plist"
