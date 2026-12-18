#!/bin/bash
# Publish src/ai/ai-model-registry.json to the public feed (Cloudflare Pages project yoy-registry).
#
# WHY: yoy-ai/registry is not writable by this account (measured: permissions.push=false) and froze at 5.9.6 on
# 2026-11-07 while the app shipped 5.9.16. The app's feed URL now points here instead, so the weekly loop can
# actually complete: merge → publish → every app looks it up.
#
# Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (also read from ~/YOY/.yoy-secrets.env).
# Usage: scripts/publish-registry-feed.sh [--check]
set -u
REPO="${YOY_REPO:-$HOME/YOY/source}"
cd "$REPO" || { echo "repo not found: $REPO" >&2; exit 1; }
[ -f "$HOME/YOY/.yoy-secrets.env" ] && { set -a; . "$HOME/YOY/.yoy-secrets.env"; set +a; }
: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN required}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID required}"
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID

LOCAL="src/ai/ai-model-registry.json"
VER=$(node -p "require('./$LOCAL')._meta.version")
FEED_URL="https://yoy-registry.pages.dev/ai-model-registry.json"

feed_ver() { curl -fsS -m 20 "$FEED_URL" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d);process.stdout.write((j._meta&&j._meta.version)||j.version||'?')}catch(e){process.stdout.write('?')}})"; }

REMOTE=$(feed_ver)
if [ "${1:-}" = "--check" ]; then
  echo "local=$VER feed=$REMOTE"
  [ "$VER" = "$REMOTE" ] && exit 0 || exit 3
fi
if [ "$VER" = "$REMOTE" ]; then echo "[registry-feed] feed already at $VER — nothing to do"; exit 0; fi

STAGE=$(mktemp -d)
cp "$LOCAL" "$STAGE/ai-model-registry.json"
printf 'YOY AI model registry feed\n' > "$STAGE/index.html"
npx --yes wrangler pages deploy "$STAGE" --project-name yoy-registry --branch main --commit-dirty=true 2>&1 | tail -4
rm -rf "$STAGE"
# CDN propagation is not instant: poll for up to ~2 minutes before declaring failure. A publish that landed but was
# reported as failed is exactly the false alarm that trains people to ignore the job (hit for real on 5.9.17).
NEW=""
for i in 1 2 3 4 5 6 7 8; do
  sleep 15
  NEW=$(feed_ver)
  if [ "$NEW" = "$VER" ]; then echo "[registry-feed] ✅ feed now serving $VER (after $((i*15))s)"; exit 0; fi
  echo "[registry-feed] waiting for CDN: feed=$NEW wanted=$VER (attempt $i)"
done
echo "[registry-feed] ❌ feed still $NEW (wanted $VER) after 120s" >&2
exit 1
