#!/bin/bash
# W318b — Daily E2E runner (OS-level, no LLM / no token cost)
# Invoked by ~/Library/LaunchAgents/com.yoy.daily-e2e.plist at 04:00 daily.
# Writes: ~/YOY/DavidParker/workspace/e2e-daily/{last-run.json,run.log}
# On failure: writes FAIL-marker + macOS notification so Boss sees it immediately.

set -uo pipefail

REPO="$HOME/YOY/deploy-main"
OUT="$HOME/YOY/DavidParker/workspace/e2e-daily"
LOG="$OUT/run.log"
NODE="$(command -v node || echo /usr/local/bin/node)"
mkdir -p "$OUT"

STAMP="$(date '+%Y-%m-%d %H:%M:%S %Z')"
echo "===== $STAMP =====" >> "$LOG"

if [ ! -f "$REPO/scripts/chat-link-rig/daily-e2e.js" ]; then
  echo "FATAL: daily-e2e.js not found at $REPO" >> "$LOG"
  echo "MISSING_RIG $STAMP" > "$OUT/FAIL-marker"
  osascript -e 'display notification "E2E rig missing — chat link unverified" with title "YOY Daily E2E"' >/dev/null 2>&1
  exit 2
fi

cd "$REPO" || exit 2
"$NODE" scripts/chat-link-rig/daily-e2e.js >> "$LOG" 2>&1
RC=$?

if [ $RC -eq 0 ]; then
  rm -f "$OUT/FAIL-marker"
  echo "RESULT: HEALTHY (rc=0)" >> "$LOG"
else
  echo "RESULT: DEGRADED (rc=$RC)" >> "$LOG"
  echo "FAILED $STAMP rc=$RC — see $LOG" > "$OUT/FAIL-marker"
  osascript -e 'display notification "Chat link E2E FAILED — open YOY for details" with title "YOY Daily E2E" sound name "Basso"' >/dev/null 2>&1
fi

# keep the log bounded (last 2000 lines)
if [ -f "$LOG" ]; then
  tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

exit $RC
