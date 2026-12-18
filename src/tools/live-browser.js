/**
 * live-browser.js — Session Bridge (W3–W5 runtime wiring)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * Composes the previously-ORPHANED modules into ONE runtime entry point:
 *   • browser-registry  → which browser, is it installed, is it CDP-capable
 *   • browser-attach    → read-only attach to the user's REAL logged-in session
 *   • consent-guard     → write-consent gate for any mutating action
 *
 * Goal: KILL the login-wall dead-end. YOY can read the user's real tabs from
 * ANY channel without launching a clean isolated profile.
 *
 * HARD RULE: read-only by default. This module NEVER writes to a user profile
 * dir — it only stats paths and issues CDP GET /json/* requests.
 */

const registry = require("./browser-registry");
const attach = require("./browser-attach");
const { classifyAction } = require("./consent-guard");

// Default CDP port. Per-browser overrides may be supplied by the caller.
const DEFAULT_CDP_PORT = (() => {
  try {
    const cfg = require("../runtime/runtime-config-reader").readConfig();
    const p = cfg?.ports?.cdp;
    if (typeof p === "number" && p > 0) return p;
  } catch (e) {
    // [LaneB] config unreadable (not merely absent) — 9222 fallback must be
    // visible; this IIFE runs once at load, so this log is bounded to 1 line.
    console.warn(
      "[live-browser] runtime-config unreadable (" + ((e && e.message) || e) + ") — defaulting CDP port to 9222",
    );
  }
  return 9222;
})();

/** List every known browser with availability + profile (read-only). */
function listBrowsers(deps = {}) {
  return registry.listRegistry(deps);
}

/**
 * Attach READ-ONLY to a live browser on the given CDP port and return its tabs.
 * Never mutates the profile. Returns a STRUCTURED result — never throws.
 */
async function attachToLiveBrowser(port = DEFAULT_CDP_PORT, host = "127.0.0.1") {
  try {
    return await attach.attachReadOnly(port, host);
  } catch (e) {
    return {
      ok: false,
      port,
      readOnly: true,
      code: "ATTACH_ERROR",
      error: e && e.message ? e.message : String(e),
      nextStep: `Ensure the target browser is running with --remote-debugging-port=${port}.`,
    };
  }
}

/**
 * Resolve a browser by name and, if it has a live CDP endpoint, read its tabs.
 * Read-only end to end.
 */
async function readTabs(name, port = DEFAULT_CDP_PORT, host = "127.0.0.1") {
  const r = registry.resolveBrowser(name);
  if (!r.ok)
    return { ok: false, code: r.code, error: r.error, available: r.available, nextStep: "Pick an installed browser." };
  if (!r.cdpCapable) {
    return {
      ok: false,
      code: "NON_CDP_BROWSER",
      error: `${r.browser} (${r.family}) is not CDP-capable — use the AppleScript/WebDriver adapter.`,
      browser: r.browser,
      nextStep: `Use the ${r.family} adapter instead of CDP.`,
    };
  }
  const out = await attachToLiveBrowser(port, host);
  return { ...out, browser: r.browser, executable: r.executable };
}

/**
 * Run `fn` while PROVING the given profile dir is byte-identical before/after.
 * Used to assert the read-only guarantee on a real user profile.
 */
async function withProfileUnchanged(profileDir, fn) {
  const before = attach.captureProfileFingerprint(profileDir);
  let result;
  try {
    result = await fn();
  } finally {
    /* nothing to clean — read-only */
  }
  const after = attach.captureProfileFingerprint(profileDir);
  const check = attach.assertProfileUnchanged(before, after);
  return { result, profileUntouched: check.unchanged, fingerprint: { before, after }, reason: check.reason };
}

/**
 * Consent gate for a browser action. Reads are allowed; writes require consent.
 * Returns the structured decision from consent-guard — never throws.
 */
function gateAction(action, consent = false) {
  // Mirror ConsentGuard.check semantics exactly: reads allowed; writes AND
  // unknown actions require explicit consent (fail-safe, never fail-open).
  const kind = classifyAction(action);
  if (kind === "read") return { allowed: true, kind };
  if (kind === "write" && consent) return { allowed: true, kind };
  return {
    allowed: false,
    kind,
    code: "CONSENT_REQUIRED",
    error: `Action "${action}" requires explicit consent (kind=${kind}).`,
  };
}

module.exports = {
  listBrowsers,
  attachToLiveBrowser,
  readTabs,
  withProfileUnchanged,
  gateAction,
};
