#!/usr/bin/env bash
# verify-backlog-ship.sh — one-command READ-ONLY acceptance check for the YOY backlog ship.
#
# WHY THIS EXISTS
#   Boss's unblock for the backlog is three git commands:
#       cd ~/YOY/source && git rebase --abort
#       git merge --ff-only ship/backlog-bundle-v2-20261027
#       git merge --no-ff  fix/gitignore-supabase-functions
#   Before this script, proving those worked meant re-reading a 2000+ line ledger and
#   hand-running ~12 probes. This collapses it to: bash scripts/verify-backlog-ship.sh
#
# GUARANTEES
#   * READ-ONLY. No writes, no commits, no network mutations, no deploys, no billing.
#     The only network calls are GET/POST probes whose sole purpose is to read a status
#     code (the Stripe probe posts an empty body; it cannot create a webhook).
#   * Never exits 0 while something is RED.
#
# USAGE
#   bash scripts/verify-backlog-ship.sh              # fast: git + probe checks (~15s)
#   bash scripts/verify-backlog-ship.sh --with-tests # + vitest for the MS-cert pins (~60s)
#
# EXIT CODES
#   0 = nothing RED (WARNs allowed)   1 = at least one RED   2 = wrong directory

set -uo pipefail

WITH_TESTS=0
[ "${1:-}" = "--with-tests" ] && WITH_TESTS=1

RED=0; WARN=0
pass() { printf '  \033[32mPASS\033[0m  %s\n' "$*"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$*"; RED=$((RED+1)); }
warn() { printf '  \033[33mWARN\033[0m  %s\n' "$*"; WARN=$((WARN+1)); }
info() { printf '  \033[36mINFO\033[0m  %s\n' "$*"; }
head2() { printf '\n\033[1m%s\033[0m\n' "$*"; }

# ---------------------------------------------------------------- location
head2 "0. Location"
REPO="${YOY_REPO:-$HOME/YOY/source}"
if ! git -C "$REPO" rev-parse --git-dir >/dev/null 2>&1; then
  printf '  \033[31mFATAL\033[0m  %s is not a git repo (set YOY_REPO=...)\n' "$REPO" >&2
  exit 2
fi
info "repo = $REPO"

SHIP_BRANCH="ship/backlog-bundle-v2-20261027"
GITFIX_BRANCH="fix/gitignore-supabase-functions"
SAFETY_REF="safety/detached-w139-20261027-0542"

# ---------------------------------------------------------------- 1. repo state
head2 "1. Repo state (is the ship actually landed?)"

HEAD_SHA=$(git -C "$REPO" rev-parse --short HEAD)
BRANCH=$(git -C "$REPO" branch --show-current)
info "HEAD=$HEAD_SHA  branch=${BRANCH:-<detached>}"

if [ -d "$REPO/.git/rebase-merge" ]; then
  WANT=$(wc -l < "$REPO/.git/rebase-merge/git-rebase-todo" 2>/dev/null | tr -d ' ')
  DONE_N=$(wc -l < "$REPO/.git/rebase-merge/done" 2>/dev/null | tr -d ' ')
  fail "rebase IN PROGRESS ($DONE_N done / ${WANT:-?} remaining) — a human must finish it: 'git rebase --abort' or '--continue'"
else
  pass "no rebase in progress"
fi

if [ -z "$BRANCH" ]; then
  fail "HEAD is detached — merges would land outside any branch"
else
  pass "on branch '$BRANCH'"
fi

UNMERGED=$(git -C "$REPO" diff --name-only --diff-filter=U 2>/dev/null | wc -l | tr -d ' ')
[ "$UNMERGED" -eq 0 ] && pass "0 unmerged paths" || fail "$UNMERGED unmerged paths remain"

# Is the ship branch reachable from HEAD?
if git -C "$REPO" rev-parse --verify -q "$SHIP_BRANCH" >/dev/null; then
  SHIP_SHA=$(git -C "$REPO" rev-parse --short "$SHIP_BRANCH")
  if git -C "$REPO" merge-base --is-ancestor "$SHIP_BRANCH" HEAD 2>/dev/null; then
    pass "$SHIP_BRANCH ($SHIP_SHA) is merged into HEAD"
  else
    AHEAD=$(git -C "$REPO" rev-list --count HEAD.."$SHIP_BRANCH" 2>/dev/null)
    fail "$SHIP_BRANCH ($SHIP_SHA) NOT in HEAD ($AHEAD commits missing) — the MS-cert fix is not shipped"
  fi
else
  fail "branch $SHIP_BRANCH does not exist — was the worktree removed?"
fi

if git -C "$REPO" rev-parse --verify -q "$GITFIX_BRANCH" >/dev/null; then
  if git -C "$REPO" merge-base --is-ancestor "$GITFIX_BRANCH" HEAD 2>/dev/null; then
    pass "$GITFIX_BRANCH is merged into HEAD"
  else
    warn "$GITFIX_BRANCH exists but not merged (repo hygiene only, not cert-blocking)"
  fi
else
  warn "branch $GITFIX_BRANCH not found (repo hygiene only)"
fi

if git -C "$REPO" rev-parse --verify -q "$SAFETY_REF" >/dev/null; then
  info "recovery point $SAFETY_REF = $(git -C "$REPO" rev-parse --short "$SAFETY_REF")"
else
  warn "recovery ref $SAFETY_REF missing — if you still need it, stop and look before any history rewrite"
fi

# ---------------------------------------------------------------- 2. ship contents
head2 "2. Ship contents (the two Store rejections)"

if git -C "$REPO" rev-parse --verify -q "$SHIP_BRANCH" >/dev/null; then
  REF="$SHIP_BRANCH"
else
  REF="HEAD"
fi

PNGS=$(git -C "$REPO" ls-tree -r --name-only "$REF" -- build/appx 2>/dev/null | grep -c '\.png$')
if [ "$PNGS" -ge 62 ]; then
  pass "build/appx holds $PNGS tile PNGs (>=62 expected, real assets not placeholders)"
else
  fail "build/appx holds only $PNGS PNGs — electron-builder WILL silently fall back to SampleAppx.* placeholder (policy 10.1.1.11)"
fi

for f in src/tests/unit/ms-cert-appx-tiles.test.js src/tests/unit/ms-cert-trial-relay.test.js; do
  if git -C "$REPO" cat-file -e "$REF:$f" 2>/dev/null; then
    pass "pin present: $f"
  else
    fail "missing regression pin: $f"
  fi
done

# scheduler every-N-days parser (item J)
SCHED_SRC=$(git -C "$REPO" show "$REF:src/runtime/scheduler/index.js" 2>/dev/null)
if printf '%s' "$SCHED_SRC" | grep -q "dayMatch"; then
  pass "scheduler parses day/week units (dayMatch present — item J fix)"
else
  fail "scheduler has no dayMatch — 'every N days' still silently degrades to DAILY (item J)"
fi

# .gitignore must not swallow new supabase functions (item C side finding)
GI=$(git -C "$REPO" show "$REF:.gitignore" 2>/dev/null)
if printf '%s' "$GI" | grep -q 'supabase/functions'; then
  pass ".gitignore un-ignores supabase/functions (new edge functions are committable)"
else
  warn ".gitignore has no supabase/functions rule — a new edge function may be silently ignored"
fi

# ---------------------------------------------------------------- 3. external probes
head2 "3. Live probes (read-only)"

code() { curl -s -o /dev/null -m 12 -w '%{http_code}' "$@" 2>/dev/null; }
CTRL=$(code https://yoyai.io)
if [ "$CTRL" = "200" ]; then
  pass "control https://yoyai.io -> 200 (probes below are meaningful)"
else
  warn "control https://yoyai.io -> $CTRL (network/DNS may be flaky; treat probe results as inconclusive)"
fi

# A: custom domain auth
AUTH=$(code https://auth.yoyai.io/auth/v1/health)
case "$AUTH" in
  401) pass "A: auth.yoyai.io/auth/v1/health -> 401 (domain live, GoTrue healthy)" ;;
  000) fail "A: auth.yoyai.io unreachable (DNS/TLS) — custom domain is down" ;;
  *)   warn "A: auth.yoyai.io/auth/v1/health -> $AUTH (expected 401)" ;;
esac

# C: stripe webhook deploy state
STRIPE=$(curl -s -o /dev/null -m 12 -w '%{http_code}' -X POST \
  https://yinasmcktrvvwlehbhzv.supabase.co/functions/v1/stripe-webhook \
  -H 'content-type: application/json' -d '{}' 2>/dev/null)
case "$STRIPE" in
  400) pass "C: stripe-webhook -> 400 (DEPLOYED and rejecting an unsigned body = correct)" ;;
  404) fail "C: stripe-webhook -> 404 (NOT deployed — every Stripe delivery fails; item C open)" ;;
  000) warn "C: stripe-webhook unreachable (000) — network or project down" ;;
  *)   warn "C: stripe-webhook -> $STRIPE (deployed but unexpected status; check function logs)" ;;
esac

# B: keyless trial relay
TRIAL=$(code https://trial.yoyai.io/v1/models)
case "$TRIAL" in
  000) fail "B: trial.yoyai.io -> 000 (relay has NO DNS — keyless install still shows 'No AI provider configured', policy 10.1.2.10)" ;;
  200) pass "B: trial.yoyai.io -> 200 (keyless relay alive)" ;;
  *)   warn "B: trial.yoyai.io -> $TRIAL (host resolves but relay is not serving an OpenAI-compatible model list)" ;;
esac

# F: tailscale
if command -v tailscale >/dev/null 2>&1; then
  TS=$(tailscale status --json 2>/dev/null | tr -d ' \n' | grep -o '"BackendState":"[^"]*"' | head -1 | cut -d'"' -f4)
  [ "$TS" = "Running" ] && pass "F: tailscale BackendState=Running" || warn "F: tailscale BackendState=${TS:-unknown}"
else
  info "F: tailscale CLI not installed here — skipped"
fi

# ---------------------------------------------------------------- 4. optional tests
if [ "$WITH_TESTS" -eq 1 ]; then
  head2 "4. Regression tests"
  if [ -x "$REPO/node_modules/.bin/vitest" ]; then
    OUT=$(cd "$REPO" && ./node_modules/.bin/vitest run \
      src/tests/unit/ms-cert-appx-tiles.test.js \
      src/tests/unit/ms-cert-trial-relay.test.js 2>&1 | tail -20)
    printf '%s\n' "$OUT" | sed 's/^/  /'
    if printf '%s' "$OUT" | grep -qE 'Tests +[0-9]+ passed'; then
      pass "vitest: MS-cert regression pins green"
    else
      fail "vitest: MS-cert pins did not report all-passing"
    fi
  else
    warn "vitest not installed in $REPO/node_modules — run 'npm ci' first"
  fi
fi

# ---------------------------------------------------------------- summary
head2 "SUMMARY"
printf '  RED=%d  WARN=%d\n' "$RED" "$WARN"
if [ "$RED" -eq 0 ]; then
  printf '  \033[32mACCEPTED\033[0m — nothing blocking.\n'
else
  printf '  \033[31mNOT ACCEPTED\033[0m — %d red item(s) above.\n' "$RED"
fi
exit $([ "$RED" -eq 0 ] && echo 0 || echo 1)
