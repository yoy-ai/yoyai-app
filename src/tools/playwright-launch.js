/**
 * playwright-launch.js — ONE owner for every Playwright Chromium launch.
 * ─────────────────────────────────────────────────────────────────────────────
 * ROOT CAUSE (2026-12-12 audit): YOY does not ship Playwright's browsers and has
 * no post-install hook, so on a fresh install `pw.chromium.launch()` throws
 *   "browserType.launch: Executable doesn't exist at ~/Library/Caches/ms-playwright/…"
 * and the isolated browser tier is dead for as long as it stays missing. Measured
 * on this machine (browser-agent-audit.log): all 13 `session_start_error` rows on
 * the isolated tier carry this one error (2026-11-02 → 11-17), and nothing in the
 * repo installs the bundled browser afterwards (no post-install hook, no packaging
 * rule), so the tier does not heal by itself. The log's `session_started` rows are
 * NOT evidence either way: every one carries the test fixture URL a.test.
 *
 * FIX: every launch site goes through launchChromium(). It tries, in order:
 *   1. Playwright's own bundled Chromium (what launch() does today);
 *   2. an explicit executablePath found on disk (existing discovery owner:
 *      cdp-chrome-finder — system Chrome/Edge/… first, then any Playwright cache);
 *   3. nothing left → a typed error that names the real cause and the fix.
 *
 * The fallback list is not cached across failures: a user who installs the
 * browsers later (or installs Chrome) must be picked up on the next launch
 * without restarting YOY.
 *
 * Usage:
 *   const { launchChromium } = require("./playwright-launch");
 *   const browser = await launchChromium(pw, { headless: true });
 */

const path = require("path");

const CHROME_FINDER = "./cdp-chrome-finder";

// Bounded trail — ONE place a fallback is visible. Fail-open: never throws.
const _fallbackTrail = { used: 0, probesFailed: 0, lastProbe: null, lastExecutable: null, lastCause: null };
// Same shape as cdp-chrome-finder's _probeTrail: count every failed probe, warn once.
function _noteProbeFailed(site, err) {
  _fallbackTrail.probesFailed += 1;
  _fallbackTrail.lastProbe = site;
  if (_fallbackTrail.probesFailed > 1) return;
  try {
    console.warn(
      `[browser-launch] browser probe failed — ${site} skipped (${String((err && err.message) || err).slice(0, 200)})`,
    );
  } catch (_) {
    return; // logging must never throw
  }
}
function _noteFallbackUsed(executable, cause) {
  _fallbackTrail.used += 1;
  _fallbackTrail.lastExecutable = executable || null;
  _fallbackTrail.lastCause = String((cause && cause.message) || cause || "").slice(0, 160);
  if (_fallbackTrail.used > 1) return; // warn once — the trail keeps counting
  try {
    console.warn(
      `[browser-launch] Playwright's bundled Chromium is not installed — launching the system browser instead (${executable}). ` +
        `Run "npx playwright install chromium" to use the bundled one. Cause: ${_fallbackTrail.lastCause}`,
    );
  } catch (_) {
    return; // logging must never throw
  }
}

// The error Playwright raises when its executable is missing. Matched on the
// message text because Playwright does not export an error class for it.
function _isMissingExecutableError(err) {
  // Plain alternation of literals, no nested quantifier. Two shapes only:
  //   • Playwright's own text when its bundled browser is absent
  //     ("browserType.launch: Executable doesn't exist at <path>")
  //   • an explicit executablePath that is not on disk ("Failed to launch: ... ENOENT")
  const m = String((err && err.message) || err || "");
  return /browserType\.launch: Executable doesn't exist|Failed to launch: [^\n]*\bENOENT\b/i.test(m);
}

// Resolves to an on-disk browser binary, or null. Each probe is isolated so one
// failing candidate never hides the next (same shape as cdp-chrome-finder).
function _findSystemExecutable() {
  try {
    const { findChromeBinary } = require(CHROME_FINDER);
    const found = findChromeBinary();
    if (found) return found;
  } catch (e) {
    // finder unavailable (non-standard build) — fall through to the direct probes
    _noteProbeFailed("chrome-finder", e);
  }
  const fs = require("fs");
  const os = require("os");
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          path.join(os.homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : ["google-chrome", "google-chrome-stable", "chromium", "microsoft-edge"];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) {
      // this candidate is unreadable — try the next one
      _noteProbeFailed("candidate:" + c, e);
    }
  }
  return null;
}

/**
 * Launch Chromium through the single owner. Never throws a bare Playwright
 * error: when no browser at all can be launched the error carries
 * `.code = "YOY_BROWSER_NOT_FOUND"` and a message that says what to do.
 *
 * @param {import("playwright")} pw — the playwright module (pw.chromium)
 * @param {Parameters<import("playwright").BrowserType["launch"]>[0]} [options]
 * @param {string[]} [options.args]
 */
async function launchChromium(pw, options = {}) {
  if (!pw || !pw.chromium || typeof pw.chromium.launch !== "function") {
    const err = new Error('Playwright is not available — run "npm install" to restore it.');
    err.code = "YOY_PLAYWRIGHT_MISSING";
    throw err;
  }
  // Kept outside the catch block: the cause is reused below when building the
  // typed error, and a catch parameter is out of scope after its block.
  let first = null;
  try {
    return await pw.chromium.launch(options);
  } catch (e) {
    if (!_isMissingExecutableError(e)) throw e;
    // A caller-supplied executablePath is an explicit choice. Swapping it for a
    // different browser would silently run something the caller did not ask for,
    // so a missing caller path is reported, never replaced. The fallback below is
    // only for the case the caller did not choose a binary (the default bundled one).
    if (options && options.executablePath) {
      const err = new Error(
        `Could not launch the browser at the requested path (${options.executablePath}): it does not exist or cannot start. ` +
          `Remove executablePath to use the default browser. Cause: ${e.message}`,
      );
      err.code = "YOY_BROWSER_NOT_FOUND";
      err.firstCause = e;
      throw err;
    }
    first = e;
  }
  // Bundled Chromium is missing → fall back to a browser that is on disk.
  const executable = _findSystemExecutable();
  if (executable) {
    const { channel, ...rest } = options || {};
    const withPath = { ...rest, executablePath: executable };
    try {
      const browser = await pw.chromium.launch(withPath);
      _noteFallbackUsed(executable, first);
      return browser;
    } catch (second) {
      // The system binary refused to start under Playwright — report both
      // causes so the real one is not hidden behind the first.
      const err = new Error(
        `Could not launch a browser. Playwright's bundled Chromium is missing (${first.message}). ` +
          `The system browser at ${executable} also failed to start: ${second.message}`,
      );
      err.code = "YOY_BROWSER_LAUNCH_FAILED";
      err.firstCause = first;
      err.secondCause = second;
      throw err;
    }
  }
  const err = new Error(
    "Could not launch a browser: Playwright's bundled Chromium is not installed and no system browser " +
      '(Chrome / Edge / Chromium) was found. Fix: run "npx playwright install chromium" in the YOY install folder, ' +
      "or install Google Chrome.",
  );
  err.code = "YOY_BROWSER_NOT_FOUND";
  err.firstCause = first;
  throw err;
}

module.exports = {
  launchChromium,
  __trail: () => ({ ..._fallbackTrail }),
  __resetForTests: () => {
    _fallbackTrail.used = 0;
    _fallbackTrail.probesFailed = 0;
    _fallbackTrail.lastProbe = null;
    _fallbackTrail.lastExecutable = null;
    _fallbackTrail.lastCause = null;
  },
};
