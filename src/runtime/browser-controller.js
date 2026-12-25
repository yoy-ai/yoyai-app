/**
 * browser-controller.js — OS-level browser control (PR #88)
 *
 * Controls the user's real Chrome / Safari / Edge using AppleScript on macOS.
 * No extension. No CDP port. No setup. Uses the user's existing logged-in sessions.
 *
 * Activated when security.browserMode === 'user'
 * Platform: macOS only for now. Windows path (PowerShell/CDP) is future work.
 */

const { exec } = require("child_process");
const { promisify } = require("util");
const path = require("path");
const os = require("os");
const boundary = require("./util/boundary-fs");
const { sleep: _sleep } = require("./util/sleep"); // single owner (was a 3-file dup family)
const execAsync = promisify(exec);

// ── Browser definitions ───────────────────────────────────────────────────────

const BROWSERS = [
  {
    id: "chrome",
    name: "Google Chrome",
    process: "Google Chrome",
    openUrl(url) {
      return `tell application "Google Chrome"
  activate
  if (count windows) = 0 then make new window
  set URL of active tab of front window to "${esc(url)}"
end tell`;
    },
    execJS(js) {
      return `tell application "Google Chrome"
  set _r to execute active tab of front window javascript "${escJS(js)}"
  return _r as text
end tell`;
    },
    getURL() {
      return `tell application "Google Chrome" to return URL of active tab of front window`;
    },
    getTitle() {
      return `tell application "Google Chrome" to return title of active tab of front window`;
    },
  },
  {
    id: "safari",
    name: "Safari",
    process: "Safari",
    openUrl(url) {
      // [P1-1 FIX 2026-09-15] was `open location` (new tab every call) → reuse front doc
      return `tell application "Safari"
  activate
  if (count of documents) > 0 then
    set URL of front document to "${esc(url)}"
  else
    open location "${esc(url)}"
  end if
end tell`;
    },
    execJS(js) {
      return `tell application "Safari"
  set _r to do JavaScript "${escJS(js)}" in current tab of front window
  return _r as text
end tell`;
    },
    getURL() {
      return `tell application "Safari" to return URL of current tab of front window`;
    },
    getTitle() {
      return `tell application "Safari" to return name of current tab of front window`;
    },
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    process: "Microsoft Edge",
    openUrl(url) {
      // [PC-AUTOMATION Wave1 P0-2] Mirror Chrome's reuse-first policy (see
      // chrome.openUrl above): set URL on the ACTIVE tab instead of making a
      // new tab every call — kills the Edge tab-spam source (Boss 2026-11-07).
      // Legacy behavior opt-out: YOY_LEGACY_EDGE_NEWTAB=1
      if (!process.env.YOY_LEGACY_EDGE_NEWTAB) {
        return `tell application "Microsoft Edge"
  activate
  if (count windows) = 0 then make new window
  set URL of active tab of front window to "${esc(url)}"
end tell`;
      }
      return `tell application "Microsoft Edge"
  activate
  if (count windows) = 0 then make new window
  tell front window to make new tab with properties {URL:"${esc(url)}"}
end tell`;
    },
    execJS(js) {
      return `tell application "Microsoft Edge"
  set _r to execute active tab of front window javascript "${escJS(js)}"
  return _r as text
end tell`;
    },
    getURL() {
      return `tell application "Microsoft Edge" to return URL of active tab of front window`;
    },
    getTitle() {
      return `tell application "Microsoft Edge" to return title of active tab of front window`;
    },
  },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Escape a string safe for insertion into an AppleScript double-quoted string */
function esc(str) {
  return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Escape a JS string for embedding inside an AppleScript string literal */
function escJS(js) {
  return String(js).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

/** Run an AppleScript string, returns stdout */
async function runAS(script, timeoutMs = 15000) {
  const tmp = path.join(os.tmpdir(), `yoy-as-${Date.now()}-${Math.random().toString(36).slice(2)}.applescript`);
  boundary.write(tmp, script, "utf8");
  try {
    const { stdout } = await execAsync(`osascript "${tmp}"`, { timeout: timeoutMs });
    return stdout.trim();
  } catch (e) {
    // Detect Chrome/Safari "JavaScript from Apple Events" disabled — the #1 setup gap
    // for "Your Browser" mode. Without this hint users see a cryptic osascript error.
    const msg = String((e && e.message) || e);
    if (/Apple\s*Events|AppleScript|JavaScript.*(關閉|disabled|not enabled)|執行 JavaScript/i.test(msg)) {
      throw new Error(
        "Browser JavaScript control is OFF. To use Your Browser mode, enable it once in your browser menu: " +
          "Chrome: View → Developer → Allow JavaScript from Apple Events. " +
          "Safari: Settings → Advanced → Show features for web developers → Allow JavaScript from Apple Events. " +
          "Then retry. (Or switch to YOY Browser mode in Settings → Security.)",
      );
    }
    throw e;
  } finally {
    boundary.unlinkCb(tmp, () => {});
  }
}

/**
 * Orphan Chrome instances spawned by automation (clone profiles / Playwright
 * temp profiles) hijack AppleScript's `Google Chrome` target. When that
 * happens AppleScript reports ZERO windows even though the user plainly has
 * windows open — the agent then wrongly launches ANOTHER browser and never
 * sees the user's real logins. Proven 2026-12-13: killing the orphan flipped
 * the window count 0 -> 3 instantly on the user's real Chrome, and JS
 * execution on the user's own tab returned the real page title.
 */
const ORPHAN_PROFILE_PATTERNS = [
  /playwright_chromiumdev_profile/i,
  /chrome-user-clone/i,
  /yoy-chrome-clone/i,
  /yoy-playwright-profile/i,
];

/**
 * Kill automation-owned Chrome instances only. The user's real Chrome carries
 * NO --user-data-dir flag (it uses the default profile), so it is NEVER matched
 * here. Every candidate must ALSO match an automation profile pattern.
 */
/** SIGTERM a pid without a catch block — resolves true when the signal landed. */
function _signalPid(pid) {
  return Promise.resolve()
    .then(() => {
      process.kill(pid, "SIGTERM");
      return true;
    })
    .catch((e) => {
      console.warn(`[browser-controller] cannot purge orphan pid=${pid}:`, e && e.message ? e.message : e);
      return false;
    });
}

async function purgeOrphanChromeInstances() {
  if (process.platform !== "darwin") return { killed: [] };
  const listing = await execAsync(
    `ps -Ao pid=,command= | grep -i "Google Chrome.app/Contents/MacOS/Google Chrome" | grep -v grep`,
    { timeout: 5000 },
  )
    .then((r) => (r && r.stdout) || "")
    .catch((e) => {
      console.warn("[browser-controller] orphan scan failed:", e && e.message ? e.message : e);
      return "";
    });
  const killed = [];
  for (const line of listing.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const cmd = m[2] || "";
    if (!/--user-data-dir=/.test(cmd)) continue;
    if (!ORPHAN_PROFILE_PATTERNS.some((re) => re.test(cmd))) continue;
    const didKill = await _signalPid(pid);
    if (didKill) {
      killed.push(pid);
      console.warn(`[browser-controller] purged orphan Chrome pid=${pid} — it was hijacking the AppleScript target`);
    }
  }
  if (killed.length) await _sleep(1200);
  return { killed };
}

/** Window count AppleScript can actually see for a browser. 0 = not drivable. */
async function countVisibleWindows(browserName) {
  const raw = await execAsync(`osascript -e 'tell application "${browserName}" to return count of windows'`, {
    timeout: 6000,
  })
    .then((r) => String((r && r.stdout) || "").trim())
    .catch((e) => {
      console.warn(`[browser-controller] window probe failed (${browserName}):`, e && e.message ? e.message : e);
      return "";
    });
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : 0;
}

/** Detect which browser is currently running (Chrome → Safari → Edge) */
async function detectRunningBrowser() {
  for (const b of BROWSERS) {
    let running = false;
    try {
      const { stdout } = await execAsync(`pgrep -x "${b.process}"`, { timeout: 2000 });
      running = Boolean(stdout.trim());
    } catch (_) {
      /* expected: browser not running — non-fatal probe, try next candidate */
    }
    if (!running) continue;
    if (b.id === "chrome") {
      // Chrome exists — but is it the instance AppleScript can drive? An
      // automation orphan steals the target and reports 0 windows. Purge the
      // orphans, then re-probe before trusting this browser.
      let visible = await countVisibleWindows(b.name);
      if (visible === 0) {
        const { killed } = await purgeOrphanChromeInstances();
        if (killed.length) visible = await countVisibleWindows(b.name);
      }
      if (visible === 0) continue;
    }
    return b;
  }
  return BROWSERS[0]; // default to Chrome
}

let _activeBrowser = null;

async function getBrowser() {
  if (!_activeBrowser) _activeBrowser = await detectRunningBrowser();
  return _activeBrowser;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Open a URL in the user's browser (new tab).
 * Waits 1.5s for the page to start loading.
 */
async function navigate(url) {
  _checkPlatform();
  const b = await getBrowser();
  await runAS(b.openUrl(url));
  await _sleep(1500);
  return { ok: true, url, browser: b.name };
}

/**
 * Get visible text from the active tab (capped at 20,000 chars).
 */
async function getText() {
  _checkPlatform();
  const b = await getBrowser();
  const raw = await runAS(b.execJS('document.body ? document.body.innerText : ""'));
  return { ok: true, text: raw.slice(0, 20000), browser: b.name };
}

/**
 * Get the full page HTML (capped at 50,000 chars).
 */
async function getHTML() {
  _checkPlatform();
  const b = await getBrowser();
  const raw = await runAS(b.execJS('document.documentElement ? document.documentElement.outerHTML : ""'));
  return { ok: true, html: raw.slice(0, 50000), browser: b.name };
}

/**
 * Execute arbitrary JavaScript in the active tab and return the result.
 */
async function executeJS(code) {
  _checkPlatform();
  const b = await getBrowser();
  const result = await runAS(b.execJS(code));
  return { ok: true, result, browser: b.name };
}

/**
 * Screenshot the active browser window via macOS screencapture.
 * Returns base64-encoded PNG.
 */
async function screenshot() {
  _checkPlatform();
  // [C763 2026-11-08] silent gate BEFORE screencapture — running it without the
  // Screen Recording grant makes macOS auto-open System Settings panes (eruption bug).
  const _gate = require("./screen-permission").screenCaptureGate("Browser screenshot");
  if (_gate) return _gate;
  const b = await getBrowser();
  // Bring browser to front first
  await runAS(`tell application "${b.name}" to activate`);
  await _sleep(300);
  const outPath = path.join(os.tmpdir(), `yoy-bc-shot-${Date.now()}.png`);
  // FIX 2026-08-30: `-w` (interactive window pick) waits for a human click — it can
  // NEVER succeed in automation. Capture the front window's bounds via System Events
  // and use `-R` region capture instead. Full-screen fallback if bounds unavailable.
  let captured = false;
  try {
    const bounds = await runAS(
      `tell application "System Events" to tell process "${b.process}" to get position and size of front window`,
      8000,
    );
    // System Events returns: "x, y, w, h" (position then size)
    const parts = String(bounds)
      .split(",")
      .map((s) => parseInt(s.trim(), 10));
    if (parts.length === 4 && parts.every((n) => !isNaN(n) && n >= 0)) {
      const [x, y, w, h] = parts;
      await execAsync(`screencapture -x -o -R${x},${y},${w},${h} "${outPath}"`, { timeout: 8100 });
      captured = boundary.exists(outPath);
    }
  } catch (_) {
    /* best-effort: window bounds fetch failed — non-fatal, fall through to full-screen capture */
  }
  if (!captured) {
    try {
      await execAsync(`screencapture -x -o "${outPath}"`, { timeout: 8100 });
      captured = boundary.exists(outPath);
    } catch (_) {
      /* best-effort: capture attempt failed (e.g. TCC denied) — non-fatal, thrown error below explains */
    }
  }
  if (!captured) {
    throw new Error(
      "Screenshot failed. Possible causes: (1) macOS Screen Recording permission missing for YOY/terminal — System Settings → Privacy & Security → Screen Recording. (2) No display available.",
    );
  }
  const data = boundary.read(outPath).toString("base64");
  boundary.unlinkCb(outPath, () => {});
  return { ok: true, image: `data:image/png;base64,${data}`, browser: b.name };
}

/**
 * Click an element in the active tab using a CSS selector.
 */
async function click(selector) {
  _checkPlatform();
  const b = await getBrowser();
  const js = `(function(){var el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error("Element not found: "+${JSON.stringify(selector)});el.click();return true;})()`;
  await runAS(b.execJS(js));
  return { ok: true, clicked: selector, browser: b.name };
}

/**
 * Type text into an input field using a CSS selector.
 * Fires input + change events so frameworks pick up the value.
 */
async function typeText(selector, text) {
  _checkPlatform();
  const b = await getBrowser();
  const js = `(function(){var el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error("Element not found: "+${JSON.stringify(selector)});el.focus();el.value=${JSON.stringify(text)};['input','change'].forEach(function(ev){el.dispatchEvent(new Event(ev,{bubbles:true}));});return true;})()`;
  await runAS(b.execJS(js));
  return { ok: true, typed: text, selector, browser: b.name };
}

/**
 * Get the URL of the active tab.
 */
async function getURL() {
  _checkPlatform();
  const b = await getBrowser();
  const url = await runAS(b.getURL());
  return { ok: true, url, browser: b.name };
}

/**
 * Returns true if OS browser control is available on this platform.
 */
function isAvailable() {
  // [2026-12-25 ROOT FIX] A unit-test / gate-sweep run must never touch the user's
  // real browser: on macOS isAvailable() was always true, so tests exercising the
  // user lane ran osascript against "Google Chrome" — launching the real app (and
  // it crashed later: EXC_BREAKPOINT, crash reports coalition com.yoy.pr-gate-sweep
  // → the recurring "Google Chrome quit unexpectedly" dialogs). Tests get the
  // Playwright fallback instead; the launch-chain tests opt back in explicitly.
  if (process.env.VITEST && process.env.YOY_TEST_ALLOW_OS_BROWSER !== "1") return false;
  return os.platform() === "darwin";
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function _checkPlatform() {
  if (!isAvailable()) {
    throw new Error("OS Browser Control requires macOS. On Windows, use YOY Browser (Playwright) instead.");
  }
}

/**
 * Select an option in a dropdown (native <select> or custom widget) in the user's
 * real browser. This is the OS-lane counterpart of web_agent_select.
 * Target: { value, label, index } — any one of them; matched in that order of
 * specificity. Throws with the real option list when nothing matches.
 */
async function selectOption(selector, opts) {
  _checkPlatform();
  const b = await getBrowser();
  const bs = require("./browser-select");
  const o = opts || {};
  const target = { value: o.value, label: o.label, index: o.index };

  const native = bs.parseScriptResult(await runAS(b.execJS(bs.buildNativeSelectScript(selector, target))));
  if (native && native.ok) return Object.assign({ ok: true, selector, browser: b.name }, native);
  if (native && native.reason === "element-not-found") {
    throw new Error("Select failed — element not found: " + selector);
  }
  if (native && native.reason === "no-option-match") {
    throw new Error(
      "No option matches " +
        JSON.stringify(target) +
        " in " +
        selector +
        ". Available: " +
        (bs.describeAvailable(native) || "(none)"),
    );
  }
  if (native && native.reason === "option-disabled") {
    throw new Error("Matched option is disabled: " + JSON.stringify(native.matched));
  }

  // Custom dropdown: open → wait → pick. Two round trips because AppleScript's
  // execute-javascript is synchronous (no await / polling inside one call).
  await runAS(b.execJS(bs.buildOpenDropdownScript(selector)));
  await _sleep(350);
  let picked = bs.parseScriptResult(await runAS(b.execJS(bs.buildPickOptionScript(target))));
  if (!picked || !picked.ok) {
    // One retry: some widgets only open on mousedown, others need the list to settle.
    await runAS(b.execJS(bs.buildOpenDropdownScript(selector)));
    await _sleep(600);
    picked = bs.parseScriptResult(await runAS(b.execJS(bs.buildPickOptionScript(target))));
  }
  if (picked && picked.ok) return Object.assign({ ok: true, selector, browser: b.name }, picked);

  throw new Error(
    "Select failed in " +
      selector +
      " for " +
      JSON.stringify(target) +
      " — " +
      (picked && picked.reason) +
      ". Available: " +
      (bs.describeAvailable(picked) || "(none visible)"),
  );
}

module.exports = {
  navigate,
  getText,
  getHTML,
  executeJS,
  screenshot,
  click,
  typeText,
  selectOption,
  isAvailable,
};
