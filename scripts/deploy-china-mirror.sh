#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# deploy-china-mirror.sh — publish the PER-PLATFORM update feeds to the China mirror
#
# WHY THIS EXISTS
# ---------------
# nindeai.cn/updates/latest-mac.yml returns 404 today, so every Chinese user's
# updater falls through to nothing. GitHub Releases is unreliable behind the
# GFW, which is exactly why the dual-updater has a China branch at all.
#
# THE CONTRACT (shared with scripts/generate-update-feed.js)
# ---------------------------------------------------------
# electron-updater resolves a *generic* provider per platform, asking for a
# sibling file literally named:
#     mac   -> latest-mac.yml
#     win   -> latest.yml
#     linux -> latest-linux.yml
# So this script publishes EVERY platform manifest present in the feed dir and
# requires at least one. It must never assume macOS: a Windows-only bundle has
# to be publishable, or the Windows feed stays a dead placeholder forever.
#
# This script is the last mile: it refuses to upload anything that would leave
# the mirror serving a dead manifest, then verifies the upload over HTTP.
#
# USAGE
#   ./scripts/deploy-china-mirror.sh --target user@host:/var/www/updates
#   ./scripts/deploy-china-mirror.sh --target ... --dry-run
#   ./scripts/deploy-china-mirror.sh --target ... --verify-only \
#       --url https://nindeai.cn/updates
#
# ENV
#   CHINA_MIRROR_TARGET   same as --target
#   CHINA_MIRROR_URL      public base URL for verification
# ---------------------------------------------------------------------------
set -euo pipefail

FEED_DIR="dist/feed"
TARGET="${CHINA_MIRROR_TARGET:-}"
PUBLIC_URL="${CHINA_MIRROR_URL:-https://nindeai.cn/updates}"
DRY_RUN=0
VERIFY_ONLY=0

# Same list, same order, as generate-update-feed.js PLATFORM_MANIFESTS.
PLATFORM_MANIFESTS=(latest-mac.yml latest.yml latest-linux.yml)
# Every artifact extension electron-builder can emit, across all platforms.
ARTIFACT_RE='[A-Za-z0-9._-]+\.(dmg|zip|exe|AppImage|deb|rpm|tar\.gz|7z)'

die() { echo "ABORT: $*" >&2; exit 1; }
say() { echo "  $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --target)      TARGET="${2:-}"; shift 2 ;;
    --url)         PUBLIC_URL="${2:-}"; shift 2 ;;
    --feed-dir)    FEED_DIR="${2:-}"; shift 2 ;;
    --dry-run)     DRY_RUN=1; shift ;;
    --verify-only) VERIFY_ONLY=1; shift ;;
    -h|--help)     sed -n '2,40p' "$0"; exit 0 ;;
    *)             die "unknown argument: $1" ;;
  esac
done

# Platform manifests present in a directory, one per line (empty string when none).
present_manifests_in() {
  local dir="$1" m
  for m in "${PLATFORM_MANIFESTS[@]}"; do
    if [ -f "${dir}/${m}" ]; then printf '%s\n' "$m"; fi
  done
  return 0
}

# First artifact filename named by a manifest.
artifact_of() {
  grep -oE "$ARTIFACT_RE" "$1" | head -1 || true
}

# ── Verification helper (shared by both modes) ─────────────────────────────
verify_public() {
  local base="$1" m checked=0
  for m in "${PLATFORM_MANIFESTS[@]}"; do
    local yml fname code
    yml="$(curl -fsSL --max-time 25 "${base}/${m}" 2>/dev/null || true)"
    if [ -z "$yml" ]; then
      say "${m}: not published (skip)"
      continue
    fi
    case "$yml" in
      *PENDING*) die "public ${m} still contains a PENDING placeholder — dead manifest" ;;
    esac
    # The manifest must name a real file and carry a sha512 for it.
    grep -qE '^files:' <<<"$yml" || die "public ${m} has no 'files:' section"
    grep -qE 'sha512:'  <<<"$yml" || die "public ${m} has no sha512 — updater will reject it"
    fname="$(grep -oE "$ARTIFACT_RE" <<<"$yml" | head -1 || true)"
    [ -n "$fname" ] || die "public ${m} names no artifact"

    # Cross-check the published artifact is actually downloadable.
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 -r 0-0 "${base}/${fname}" || true)"
    case "$code" in
      200|206) say "${m}: manifest OK, artifact reachable ${fname} (HTTP ${code})" ;;
      *)       die "public ${m}: artifact ${fname} not downloadable (HTTP ${code}) — manifest points at air" ;;
    esac
    checked=$((checked + 1))
  done
  [ "$checked" -ge 1 ] || die "no platform manifest is live at ${base} (none of ${PLATFORM_MANIFESTS[*]}) — mirror is NOT live"
  say "PUBLIC MANIFEST OK at ${base} (${checked} platform(s) verified)"
}

if [ "$VERIFY_ONLY" -eq 1 ]; then
  echo "== verify-only against ${PUBLIC_URL} =="
  verify_public "$PUBLIC_URL"
  echo "RESULT: mirror is live and serving a usable manifest."
  exit 0
fi

# ── Pre-flight: never upload a broken feed ────────────────────────────────
echo "== pre-flight =="
[ -n "$TARGET" ] || die "no target. Pass --target user@host:/path or set CHINA_MIRROR_TARGET"
[ -d "$FEED_DIR" ] || die "feed dir not found: ${FEED_DIR} (run: node scripts/generate-update-feed.js --out ${FEED_DIR})"

PRESENT="$(present_manifests_in "$FEED_DIR")"
[ -n "$PRESENT" ] || die "no update manifest in ${FEED_DIR}. electron-builder emitted none of: ${PLATFORM_MANIFESTS[*]} (run: node scripts/generate-update-feed.js --out ${FEED_DIR})"
say "platform manifests found: $(tr '\n' ' ' <<<"$PRESENT")"

while IFS= read -r m; do
  if [ -n "$m" ]; then
    if grep -q 'PENDING' "${FEED_DIR}/${m}"; then
      die "${m} contains a PENDING placeholder — refusing to publish a dead mirror"
    fi
    grep -qE 'sha512:' "${FEED_DIR}/${m}" || die "${m} has no sha512"

    art="$(artifact_of "${FEED_DIR}/${m}")"
    [ -n "$art" ] || die "${m} names no artifact"
    [ -f "${FEED_DIR}/${art}" ] || die "${m} points at ${art} but the file is not in ${FEED_DIR}"
    say "${m} -> ${art} ($(wc -c < "${FEED_DIR}/${art}") bytes)"

    # sha512 in the manifest must match the bytes on disk.
    if command -v shasum >/dev/null 2>&1; then
      want="$(grep -A3 -E "url: *${art}" "${FEED_DIR}/${m}" | grep -oE 'sha512: *[A-Za-z0-9+/=]+' | head -1 | sed 's/sha512: *//' || true)"
      if [ -z "$want" ]; then
        want="$(grep -oE 'sha512: *[A-Za-z0-9+/=]+' "${FEED_DIR}/${m}" | head -1 | sed 's/sha512: *//' || true)"
      fi
      if [ -n "$want" ]; then
        got="$(openssl dgst -sha512 -binary "${FEED_DIR}/${art}" | base64 | tr -d '\n')"
        [ "$want" = "$got" ] || die "${m}: sha512 mismatch (manifest=${want:0:16}… disk=${got:0:16}…)"
        say "${m}: sha512 matches disk bytes"
      fi
    fi
  fi
done <<< "$PRESENT"

# ── Upload ────────────────────────────────────────────────────────────────
if [ "$DRY_RUN" -eq 1 ]; then
  echo "== dry run — would rsync =="
  rsync -av --dry-run "${FEED_DIR}/" "${TARGET}/"
  echo "RESULT: dry run OK. Nothing uploaded."
  exit 0
fi

echo "== uploading to ${TARGET} =="
rsync -av --chmod=F644,D755 "${FEED_DIR}/" "${TARGET}/"

# Mirrors must not cache a manifest, or users stay on the old version forever.
# Bust EVERY platform manifest we just published, not just the mac one.
echo "== busting mirror cache =="
FIND_EXPR=""
while IFS= read -r m; do
  if [ -n "$m" ]; then
    if [ -n "$FIND_EXPR" ]; then FIND_EXPR="${FIND_EXPR} -o"; fi
    FIND_EXPR="${FIND_EXPR} -name ${m}"
  fi
done <<< "$PRESENT"
ssh "${TARGET%%:*}" "find '${TARGET#*:}' \( ${FIND_EXPR} \) -type f -exec touch {} + 2>/dev/null || true" || \
  say "cache-bust skipped (ssh find unavailable) — ensure CDN TTL is short for the manifests"

echo "== post-upload verification =="
verify_public "$PUBLIC_URL"

echo "RESULT: China mirror deployed and verified."
