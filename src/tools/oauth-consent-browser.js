/**
 * oauth-consent-browser.js — P0-A Google-identity carry (2026-12-10)
 *
 * Boss pain: the user grants Google OAuth to YOY and YOY immediately holds
 * Gmail/Calendar tokens — but that grant happens in the SYSTEM browser
 * (shell.openExternal), while the automated browser YOY drives is a different
 * profile with no Google login inside. So the moment the agent lands on
 * "Sign in with Google" it meets an empty Google sign-in page and stalls.
 *
 * What this does: opens the SAME consent URL inside YOY's own automated
 * browser profile (the one cdp-launch starts, <data>/chrome-profile) instead
 * of the system browser. The user signs in to Google ONCE there, the profile
 * now IS the user, and every later automated visit — including "Sign in with
 * Google" on third-party sites — is already authenticated.
 *
 * What this deliberately does NOT do:
 *   - Never reads, copies or moves cookies / tokens between profiles.
 *   - Never opens the consent page in the user's real Chrome profile — enforced
 *     by the launched process's own arguments, not by a flag that can be stale.
 *   - Never runs unless the user opted in: security.carryGoogleIdentity === true.
 *   - Never quits, relaunches or reconfigures a browser the user already has open.
 *
 * HOW "never the real profile" IS ENFORCED (measured, not assumed):
 *   The launcher resolves the profile as env > W30 override > config, and a
 *   real-profile launch DROPS --user-data-dir (that Chrome runs the user's own
 *   profile). Two exposures, both measured in the code, not assumed:
 *     (a) PROVENANCE: in isolated mode the launcher never quits a running
 *         Chrome, and isCDPPortOpen() is satisfied by ANY process on the port —
 *         e.g. the user's own Chrome started with --remote-debugging-port.
 *     (b) STALE FLAG: the override records the mode the NEXT launch would use,
 *         not the mode the running Chrome WAS launched in. cdp-browser.js
 *         newTab() calls disconnect() after opening a tab, and disconnect()
 *         clears _profileModeOverride while the Chrome keeps running and
 *         _chromeProcess keeps pointing at it. So a real-profile Chrome left by
 *         a W30 escalation can be alive with the override already cleared: the
 *         flag says "isolated" about a Chrome that is the user's real profile.
 *   So three gates, in this order:
 *     (1) MODE gate (decideCarry): opted in AND the effective mode is isolated.
 *     (2) PROVENANCE gate (openInAutomatedBrowser, the layer that opens the
 *         tab, so no caller can skip it): the Chrome on the debug port must be
 *         the one YOY spawned this session. Nothing on the port yet -> YOY
 *         launches its own isolated instance and re-checks. Port held by a
 *         Chrome YOY did not launch -> refuse.
 *     (3) LAUNCH-ARGUMENT gate (isOwnedDebugInstance): the spawned Chrome's own
 *         launch arguments must carry --user-data-dir. A real-profile launch
 *         removes that flag, so a Chrome without it is the user's real profile
 *         whatever the current override says. The arguments are fixed at spawn
 *         and cannot be changed afterwards — this is the evidence the flag lacks.
 *   Any refusal falls back to the system browser: the previous behaviour.
 *
 * Any failure falls back to the previous behaviour (system browser) — the
 * consent flow must never break because this optimisation is unavailable.
 *
 * New tab is opened through chrome-remote-interface's module-level New({url})
 * — the same call cdp-session.js uses to open a bind target. No hand-rolled HTTP.
 */

const ALLOWED_CONSENT_HOST = "accounts.google.com";
const logger = require("../runtime/logger.js");

// ── sources of truth ────────────────────────────────────────────────────────

/** Read the opt-in flag the same way every other non-secret setting is read. */
function readCarryConfig() {
  try {
    const { readConfig } = require("../runtime/runtime-config-reader");
    const sec = readConfig()?.security || {};
    return { enabled: sec.carryGoogleIdentity === true, browserMode: sec.browserMode || null };
  } catch (e) {
    return { enabled: false, browserMode: null, error: e?.message || String(e) };
  }
}

/** The launcher's own seam (cdp-state): W30 override + the Chrome YOY spawned. */
function readCdpSeam() {
  let override = null;
  let child = null;
  try {
    const cdpState = require("./cdp-state");
    override = cdpState.get("_profileModeOverride") || null;
    child = cdpState.get("_chromeProcess") || null;
  } catch (e) {
    // A failed seam read must not look like a healthy isolated setup: "unknown"
    // keeps every gate refusing. Recorded, because a silent read failure here
    // would leave the consent flow falling back with no trace of why.
    override = "unknown";
    logger.warn(`[oauth-consent-browser] cdp-state seam unreadable (cdpStateUnreadable): ${e?.message || String(e)}`);
  }
  return { override, child };
}

/**
 * Is the Chrome on the debug port one YOY launched itself this session, with no
 * real-profile override armed, AND launched with its own --user-data-dir?
 * Reads cdp-state when the caller passes nothing.
 * The launch-argument check is what makes this true for the Chrome that is
 * RUNNING: _profileModeOverride only says what the next launch would do.
 */
function isOwnedDebugInstance({ profileModeOverride, chromeProcess } = {}) {
  const seam = readCdpSeam();
  const override = profileModeOverride === undefined ? seam.override : profileModeOverride;
  const child = chromeProcess === undefined ? seam.child : chromeProcess;
  const alive = !!(child?.pid && !child.killed && child.exitCode === null);
  const hasOwnProfile = !!(
    child &&
    Array.isArray(child.spawnargs) &&
    child.spawnargs.some((a) => a.startsWith("--user-data-dir="))
  );
  return override === null && alive && hasOwnProfile;
}

/** Google's consent page is the only URL this module will ever open. */
function isGoogleConsentUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === ALLOWED_CONSENT_HOST;
  } catch (_) {
    return false;
  }
}

// ── gate 1: mode ────────────────────────────────────────────────────────────

/**
 * MODE gate. Would we carry at all — did the user opt in, and is the automated
 * browser configured for its OWN profile? Provenance is checked later, by the
 * layer that opens the tab (it may have to launch Chrome first).
 * Returns { carry: boolean, reason: string }.
 */
function decideCarry({ config, env, profileModeOverride } = {}) {
  const cfg = config || readCarryConfig();
  const envMode = env === undefined ? process.env.YOY_BROWSER_MODE || null : env;
  const seamOverride = profileModeOverride === undefined ? readCdpSeam().override : profileModeOverride;
  const effMode = envMode || seamOverride || cfg.browserMode;
  const realProfile = effMode === "user" || effMode === "auto";
  if (cfg.enabled !== true) return { carry: false, reason: "disabled" };
  if (realProfile) return { carry: false, reason: "real-profile-mode" };
  return { carry: true, reason: "isolated-profile" };
}

// ── gate 2: provenance + open ───────────────────────────────────────────────

async function openTab(url, CDP_PORT) {
  const { getCDP } = require("./cdp-session");
  const cdp = await getCDP();
  if (!cdp) return { ok: false, reason: "carry-failed", error: "chrome-remote-interface not installed" };
  try {
    const target = await cdp.New({ host: "127.0.0.1", port: CDP_PORT, url });
    return { ok: true, port: CDP_PORT, targetId: target?.id || null };
  } catch (e) {
    return { ok: false, reason: "carry-failed", error: e?.message || String(e) };
  }
}

/**
 * Open the Google consent URL in a NEW tab of YOY's automated browser — but
 * ONLY in a Chrome YOY itself launched in isolated mode. Structured result,
 * never throws.
 * @returns {Promise<{ok: boolean, reason?: string, error?: string, port?: number, targetId?: string}>}
 */
async function openInAutomatedBrowser(url) {
  if (!isGoogleConsentUrl(url === undefined ? "" : url)) {
    return { ok: false, reason: "not-consent-url", error: "refused: only the Google consent URL may be opened" };
  }
  const FOREIGN = {
    ok: false,
    reason: "unowned-debug-instance",
    error: "debug port is held by a Chrome YOY did not launch",
  };
  if (isOwnedDebugInstance()) {
    const { CDP_PORT } = require("./cdp-launch");
    return openTab(url, CDP_PORT);
  }
  const { isCDPPortOpen, ensureChromeWithDebug } = require("./cdp-launch");
  // Port already open and it is not ours: never open the consent page there.
  if (await isCDPPortOpen()) return FOREIGN;
  // Nothing on the port: launch YOY's own isolated instance, then PROVE it.
  const launch = await ensureChromeWithDebug();
  if (!launch.ok) return { ok: false, reason: "carry-failed", error: launch.error || "automated browser unavailable" };
  if (!isOwnedDebugInstance())
    return launch.alreadyRunning
      ? FOREIGN
      : { ok: false, reason: "unowned-debug-instance", error: "launched Chrome is not recorded as YOY-owned" };
  const { CDP_PORT } = require("./cdp-launch");
  return openTab(url, CDP_PORT);
}

// ── public API ──────────────────────────────────────────────────────────────

/**
 * Single entry point for both OAuth callers (integrations/oauth.js + gmail-oauth.js).
 * When the user opted in for the isolated profile AND the debug instance is
 * provably YOY's own Chrome, the consent page opens there. Every other case
 * returns { carried: false } so the caller does exactly what it did before.
 */
async function openConsentUrl(url) {
  let verdict;
  try {
    verdict = decideCarry();
  } catch (e) {
    return { carried: false, reason: "decide-failed", error: e?.message || String(e) };
  }
  if (!verdict.carry) return { carried: false, reason: verdict.reason };
  const opened = await openInAutomatedBrowser(url);
  if (!opened.ok) return { carried: false, reason: opened.reason || "carry-failed", error: opened.error };
  return { carried: true, targetId: opened.targetId, port: opened.port };
}

module.exports = {
  openConsentUrl,
  openInAutomatedBrowser,
  decideCarry,
  isOwnedDebugInstance,
  isGoogleConsentUrl,
  readCarryConfig,
  ALLOWED_CONSENT_HOST,
};
