#!/usr/bin/env bash
# fullsuite.sh — the ONLY sanctioned way to run this repo's full vitest suite.
#
# WHY THIS EXISTS
# On 2026-11-24 the full suite was run from a stale checkout (~/YOY/source, HEAD
# behind origin/main) and reported 8 reds that did not exist on main. Four hours
# were spent chasing failures that were an artefact of the tree, not the code.
# A suite verdict from a tree that is not origin/main is not a verdict on main.
#
# PRECONDITION (hard):
#   git rev-parse HEAD  ==  git rev-parse origin/main
# Mismatch => print "STALE TREE <head> != <main>" with BOTH FULL 40-char SHAs
# (a 9-char prefix cannot be audited), exit 3, and execute ZERO tests.
# Guarded by src/tests/unit/ops-fullsuite-stale-tree-guard.test.js.
#
# Bypass (deliberate, loud, non-authoritative):
#   YOY_FULLSUITE_ALLOW_STALE=1   -> stamps MAYBE-STALE and runs anyway.
#
# Usage:
#   bash scripts/fullsuite.sh                 # whole suite
#   bash scripts/fullsuite.sh src/tests/unit/foo.test.js   # forwarded to vitest
set -uo pipefail

ALLOW_STALE="${YOY_FULLSUITE_ALLOW_STALE:-0}"

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "FATAL: not inside a git repository"; exit 2; }
cd "$ROOT" || { echo "FATAL: cannot cd to $ROOT"; exit 2; }

HEAD_SHA="$(git rev-parse HEAD 2>/dev/null)" || { echo "FATAL: cannot read HEAD"; exit 2; }
MAIN_SHA="$(git rev-parse origin/main 2>/dev/null)" || { echo "FATAL: cannot read origin/main"; exit 2; }

SHORT_HEAD="$(printf '%s' "$HEAD_SHA" | cut -c1-9)"
SHORT_MAIN="$(printf '%s' "$MAIN_SHA" | cut -c1-9)"

if [ "$HEAD_SHA" != "$MAIN_SHA" ]; then
  if [ "$ALLOW_STALE" = "1" ]; then
    echo "MAYBE-STALE: HEAD $HEAD_SHA != origin/main $MAIN_SHA"
    echo "  YOY_FULLSUITE_ALLOW_STALE=1 set — running anyway; this result is NOT authoritative."
  else
    echo "STALE TREE $HEAD_SHA != $MAIN_SHA"
    echo "  head ($SHORT_HEAD) is not origin/main ($SHORT_MAIN) — refusing to run the full suite:"
    echo "  a verdict from this tree is not a verdict on main."
    echo "  fix: git fetch origin && git checkout --detach origin/main"
    echo "  bypass: YOY_FULLSUITE_ALLOW_STALE=1"
    exit 3
  fi
fi

echo "FULLSUITE_START @$SHORT_HEAD"
npx vitest run "$@"
RC=$?

if [ "$RC" -eq 0 ]; then STAMP="FULLSUITE_GREEN"; else STAMP="FULLSUITE_RED"; fi
if [ "$HEAD_SHA" != "$MAIN_SHA" ]; then STAMP="$STAMP(MAYBE-STALE)"; fi
echo "$STAMP @$SHORT_HEAD"
exit "$RC"
