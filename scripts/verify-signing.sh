#!/usr/bin/env bash
# ============================================================
# verify-signing.sh — YOY AI Agent release signing verifier
# ------------------------------------------------------------
# Answers ONE question definitively:
#   "Can a normal user install this build without a security
#    warning, on this platform?"
#
# Run BEFORE shipping. Exit code 0 = all checks that were
# possible passed; 1 = something is wrong or not ready.
#
#   bash scripts/verify-signing.sh            # check env + dist/
#   bash scripts/verify-signing.sh dist       # check a specific dir
# ============================================================
set -uo pipefail

DIST_DIR="${1:-dist}"
FAIL=0
WARN=0

green() { printf "\033[32m%s\033[0m\n" "$1"; }
red()   { printf "\033[31m%s\033[0m\n" "$1"; }
yel()   { printf "\033[33m%s\033[0m\n" "$1"; }
hdr()   { printf "\n\033[1m== %s ==\033[0m\n" "$1"; }

hdr "1. SIGNING ENVIRONMENT"

# --- macOS identity -------------------------------------------------
MAC_IDENTITY=""
if [[ "$(uname)" == "Darwin" ]]; then
  MAC_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | grep -o '"Developer ID Application:[^"]*"' | head -1 | tr -d '"')"
fi
if [[ -n "$MAC_IDENTITY" ]]; then
  green "macOS identity      : $MAC_IDENTITY"
else
  yel "macOS identity      : NONE — builds will be ad-hoc (Gatekeeper will block users)"
fi

# --- Apple notarization credentials ---------------------------------
# electron-builder 24 credential chain (macPackager):
#   1) APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD
#   2) APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER
#   3) APPLE_KEYCHAIN_PROFILE (notarytool keychain profile)
if [[ -n "${APPLE_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
  if [[ -n "${APPLE_TEAM_ID:-}" ]]; then
    green "Apple notarize creds: APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID set"
  else
    yel "Apple notarize creds: APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD set (APPLE_TEAM_ID unset — ok for notarytool path)"
  fi
elif [[ -n "${APPLE_ID:-}" || -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
  red "Apple notarize creds: PARTIAL — electron-builder will FAIL the build (set both, or none)"
  FAIL=1
elif [[ -n "${APPLE_API_KEY:-}" && -n "${APPLE_API_KEY_ID:-}" && -n "${APPLE_API_ISSUER:-}" ]]; then
  green "Apple notarize creds: APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER set"
elif [[ -n "${APPLE_API_KEY:-}" || -n "${APPLE_API_KEY_ID:-}" || -n "${APPLE_API_ISSUER:-}" ]]; then
  red "Apple notarize creds: PARTIAL API key — electron-builder will FAIL the build (set all three, or none)"
  FAIL=1
elif [[ -n "${APPLE_KEYCHAIN_PROFILE:-}" ]]; then
  if [[ "$(uname)" == "Darwin" ]] && xcrun notarytool history --keychain-profile "$APPLE_KEYCHAIN_PROFILE" >/dev/null 2>&1; then
    green "Apple notarize creds: keychain profile '$APPLE_KEYCHAIN_PROFILE' VALIDATED (notarytool reachable)"
  else
    yel "Apple notarize creds: keychain profile '$APPLE_KEYCHAIN_PROFILE' set but notarytool validation failed — check 'xcrun notarytool history --keychain-profile $APPLE_KEYCHAIN_PROFILE'"
  fi
else
  yel "Apple notarize creds: not set — notarization will be SKIPPED"
fi

# --- Windows signing -------------------------------------------------
WIN_CERT_SUBJECT="${CSC_NAME:-}"
if [[ -n "$WIN_CERT_SUBJECT" ]]; then
  green "Windows CSC_NAME    : $WIN_CERT_SUBJECT"
else
  yel "Windows CSC_NAME    : not set (Windows builds will be unsigned)"
fi

hdr "2. BUILD ARTEFACTS in ${DIST_DIR}"

if [[ ! -d "$DIST_DIR" ]]; then
  yel "No '${DIST_DIR}' directory — nothing to verify yet."
  exit 0
fi

APP_FOUND=0
for app in "$DIST_DIR"/mac*/*.app "$DIST_DIR"/*.app; do
  [[ -d "$app" ]] || continue
  APP_FOUND=1
  echo
  echo "-- $app"

  # signature validity
  if codesign --verify --deep --strict "$app" 2>/dev/null; then
    green "   signature      : valid"
  else
    red "   signature      : INVALID"; FAIL=1
  fi

  # Capture codesign info ONCE into a variable.
  # NOTE: piping codesign straight into `grep -q` under `set -o pipefail`
  # makes grep's early-exit SIGPIPE codesign -> pipeline returns 141 ->
  # FALSE NEGATIVE on hardened-runtime / timestamp. Never pipe live
  # codesign output into grep -q here.
  CS_INFO="$(codesign -dv --verbose=4 "$app" 2>&1 || true)"

  # signing authority (real cert vs ad-hoc)
  AUTHORITY="$(grep -E '^Authority=' <<<"$CS_INFO" | head -1 | cut -d= -f2-)"
  if [[ "$AUTHORITY" == Developer\ ID\ Application:* ]]; then
    green "   authority      : $AUTHORITY"
  else
    red "   authority      : ${AUTHORITY:-ad-hoc / none}  <-- NOT distributable"; FAIL=1
  fi

  # hardened runtime (required for notarization)
  if grep -q "flags=.*runtime" <<<"$CS_INFO"; then
    green "   hardened rt    : on"
  else
    red "   hardened rt    : OFF (notarization will fail)"; FAIL=1
  fi

  # secure timestamp
  if grep -qi "Timestamp=" <<<"$CS_INFO"; then
    green "   timestamp      : present"
  else
    yel "   timestamp      : missing (notarization requires it)"
  fi

  # notarization ticket stapled
  STAPLE_OUT="$(xcrun stapler validate "$app" 2>&1 || true)"
  if grep -qi "worked" <<<"$STAPLE_OUT"; then
    green "   notarization   : stapled ✓"
  else
    red "   notarization   : NOT stapled — Gatekeeper will block on first launch"; FAIL=1
  fi

  # Gatekeeper assessment (the real-world test)
  SPCTL_OUT="$(spctl --assess --type execute --verbose "$app" 2>&1 || true)"
  if grep -q "accepted" <<<"$SPCTL_OUT"; then
    green "   gatekeeper     : accepted ✓"
  else
    red "   gatekeeper     : REJECTED"; FAIL=1
  fi

  # stable identifiers seeded by afterPack (TCC permission grants)
  # electron-builder's own signing pass runs AFTER afterPack and re-signs
  # extraResources binaries with a filename-derived identifier ("a11y-tree").
  # That fallback is deterministic across rebuilds, so TCC stability holds
  # either way. Accept both; warn only if neither matches.
  HELPER="$app/Contents/Resources/a11y-helper/a11y-tree"
  if [[ -f "$HELPER" ]]; then
    HELPER_INFO="$(codesign -dv --verbose=4 "$HELPER" 2>&1 || true)"
    HID="$(grep -E '^Identifier=' <<<"$HELPER_INFO" | head -1 | cut -d= -f2-)"
    if [[ "$HID" == "com.yoyai.app.a11y-tree" ]]; then
      green "   helper id      : $HID"
    elif [[ "$HID" == "a11y-tree" ]]; then
      green "   helper id      : $HID (electron-builder fallback — stable, TCC-safe)"
    else
      yel "   helper id      : ${HID:-none} (expected com.yoyai.app.a11y-tree)"
    fi
  else
    yel "   helper         : not bundled"
  fi
done

if [[ "$APP_FOUND" -eq 0 ]]; then
  yel "   no .app bundle found"
fi

# Windows installers
for exe in "$DIST_DIR"/*.exe; do
  [[ -f "$exe" ]] || continue
  echo
  echo "-- $exe"
  if command -v osslsigncode >/dev/null 2>&1; then
    if osslsigncode verify "$exe" >/dev/null 2>&1; then
      green "   signature      : valid"
    else
      red "   signature      : INVALID / unsigned"; FAIL=1
    fi
  else
    yel "   signature      : cannot check (install osslsigncode: brew install osslsigncode)"
  fi
done

hdr "SUMMARY"
if [[ "$FAIL" -ne 0 ]]; then
  red "NOT RELEASE READY — fix the errors above before shipping."
  exit 1
fi
green "All checks that were possible have PASSED."
if [[ -z "$MAC_IDENTITY" ]]; then
  yel "Note: no Developer ID identity found, so no signed build could be produced."
fi
exit 0
