"use strict";
/**
 * [LOCKIN 2026-12-13] Desktop-wide browser/tab inventory — single owner.
 *
 * BOSS LAW (2026-12-13): when the user has already locked in a browser window /
 * tab, YOY must drive THAT tab. It must NOT open a new tab, a new window, or a
 * new browser. `cdpNav.listTabs()` only sees YOY's own CDP session (one browser,
 * one profile), so a user with two Chrome profiles (e.g. a personal account and
 * a client account) is invisible to the tab governor today — the agent then
 * "opens a new tab" and burns the turn on a login wall it already had open.
 *
 * This module enumerates every scriptable browser window the user has open,
 * read-only. It never launches an app: the AppleScript is wrapped in
 * `if application X is running then`, so a closed browser stays closed.
 *
 * Failure is always fail-open: a missing Automation permission (TCC), a browser
 * that ignores property reads, or a slow reply yields `{ ok: false, error }`
 * for that browser only — callers keep the CDP lane it already had.
 */

const { execFile } = require("child_process");

/** Chromium-family apps expose the same AppleScript tab model. */
const CHROMIUM_APPS = ["Google Chrome", "Brave Browser", "Microsoft Edge", "Chromium", "Vivaldi"];
const SAFARI_APP = "Safari";
const MAX_WINDOWS = 25;
const MAX_TABS = 80;
const APPLESCRIPT_TIMEOUT_MS = 6000;

function _run(script) {
  return new Promise((resolve) => {
    execFile(
      "osascript",
      ["-e", script],
      { timeout: APPLESCRIPT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          const first = String(err.message || "osascript failed").split("\n")[0];
          return resolve({ ok: false, error: first });
        }
        resolve({ ok: true, out: String(stdout || "") });
      },
    );
  });
}

/**
 * AppleScript that lists window/tab pairs for a Chromium-family app.
 * Hard-coded app names only — no user input reaches the script text.
 */
function _chromiumScript(app) {
  return [
    `if application "${app}" is running then`,
    `  tell application "${app}"`,
    '    set out to ""',
    "    set wc to count of windows",
    `    if wc > ${MAX_WINDOWS} then set wc to ${MAX_WINDOWS}`,
    "    repeat with wi from 1 to wc",
    "      set w to window wi",
    "      set tc to count of tabs of w",
    `      if tc > ${MAX_TABS} then set tc to ${MAX_TABS}`,
    "      repeat with ti from 1 to tc",
    "        set t to tab ti of w",
    '        set out to out & wi & "\\t" & ti & "\\t" & (title of t) & "\\t" & (URL of t) & "\\n"',
    "      end repeat",
    "    end repeat",
    "    return out",
    "  end tell",
    "end if",
    'return ""',
  ].join("\n");
}

/**
 * [FIX C 2026-12-25] PID-aware Chrome window enumeration via System Events.
 *
 * "tell application 'Google Chrome'" addresses ONE instance. When the user
 * runs two Chrome instances (two profiles) the other instance's windows are
 * invisible to that lane, so the agent opens a new tab on a page the user
 * already has open. System Events enumerates every process by unix id, so both
 * instances show up. Chrome does not expose its renderer tree to AX, so this
 * lane yields window TITLES only (no URL): enough to prove the window exists
 * and to focus it by pid.
 */
function _sysEventsChromeScript() {
  const SEP = "(ASCII character 9)";
  const EOL = "(ASCII character 10)";
  return [
    'tell application "System Events"',
    '  set out to ""',
    '  repeat with p in (every application process whose name is "Google Chrome")',
    "    set pid to (unix id of p)",
    "    repeat with wi from 1 to (count of windows of p)",
    "      set wn to (name of window wi of p)",
    "      set out to out & pid & " + SEP + " & wi & " + SEP + " & wn & " + EOL,
    "    end repeat",
    "  end repeat",
    "  return out",
    "end tell",
  ].join(String.fromCharCode(10));
}

function _parseWindowRows(out) {
  const rows = [];
  for (const line of String(out).split(String.fromCharCode(10))) {
    if (!line) continue;
    const parts = line.split(String.fromCharCode(9));
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const windowIndex = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(windowIndex)) continue;
    rows.push({
      id: "app:Google Chrome:pid:" + pid + ":w:" + windowIndex,
      browser: "Google Chrome",
      pid,
      windowIndex,
      tabIndex: 0,
      title: parts.slice(2).join(String.fromCharCode(9)) || "",
      url: "",
      source: "user-sysevents",
    });
  }
  return rows;
}

async function _focusByPid(tab) {
  const script = [
    'tell application "System Events"',
    "  if not (exists (first application process whose unix id is " + tab.pid + ')) then return "not-running"',
    "  tell (first application process whose unix id is " + tab.pid + ")",
    "    set frontmost to true",
    '    perform action "AXRaise" of window ' + tab.windowIndex,
    "  end tell",
    '  return "ok"',
    "end tell",
  ].join(String.fromCharCode(10));
  const res = await _run(script);
  if (!res.ok) return { ok: false, error: res.error, tab };
  const out = String(res.out).trim();
  if (out !== "ok") return { ok: false, error: out || "focus-failed", tab };
  return { ok: true, tab, focused: { browser: tab.browser, pid: tab.pid, windowIndex: tab.windowIndex } };
}

/** Safari's tab model differs: `name of tab` carries the title. */
function _safariScript() {
  return [
    `if application "${SAFARI_APP}" is running then`,
    `  tell application "${SAFARI_APP}"`,
    '    set out to ""',
    "    set wc to count of windows",
    `    if wc > ${MAX_WINDOWS} then set wc to ${MAX_WINDOWS}`,
    "    repeat with wi from 1 to wc",
    "      set w to window wi",
    "      set tc to count of tabs of w",
    `      if tc > ${MAX_TABS} then set tc to ${MAX_TABS}`,
    "      repeat with ti from 1 to tc",
    "        set t to tab ti of w",
    '        set out to out & wi & "\\t" & ti & "\\t" & (name of t) & "\\t" & (URL of t) & "\\n"',
    "      end repeat",
    "    end repeat",
    "    return out",
    "  end tell",
    "end if",
    'return ""',
  ].join("\n");
}

function _parseRows(out, browser) {
  const rows = [];
  for (const line of String(out).split("\n")) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 4) continue;
    const windowIndex = Number(parts[0]);
    const tabIndex = Number(parts[1]);
    if (!Number.isInteger(windowIndex) || !Number.isInteger(tabIndex)) continue;
    const url = parts[3] || "";
    if (!/^https?:\/\//i.test(url)) continue; // chrome://, about:, file:// stay out of the reuse pool
    rows.push({
      // Stable, human-legible id — deliberately NOT a CDP target id, so a caller
      // can never mistake it for one. `source` says which lane owns the tab.
      id: `app:${browser}:${windowIndex}:${tabIndex}`,
      browser,
      windowIndex,
      tabIndex,
      title: parts[2] || "",
      url,
      source: "user-applescript",
    });
  }
  return rows;
}

/**
 * Enumerate every open, scriptable browser window/tab on this desktop.
 * @returns {Promise<{ok:boolean, tabs:Array, browsers:Array, errors:Array}>}
 */
async function inventory() {
  const targets = CHROMIUM_APPS.map((app) => ({ app, script: _chromiumScript(app) }));
  targets.push({ app: SAFARI_APP, script: _safariScript() });

  const tabs = [];
  const browsers = [];
  const errors = [];

  for (const t of targets) {
    const res = await _run(t.script);
    if (!res.ok) {
      errors.push({ browser: t.app, error: res.error });
      continue;
    }
    const rows = _parseRows(res.out, t.app);
    if (rows.length) {
      browsers.push(t.app);
      for (const r of rows) tabs.push(r);
    }
  }

  // [FIX C 2026-12-25] If the AppleScript Chrome lane saw nothing, fall back
  // to the PID-aware System Events lane (two Chrome instances: only one is
  // addressable by the app-level AppleScript).
  const chromeCount = tabs.filter((t) => t.browser === "Google Chrome").length;
  if (chromeCount === 0) {
    const se = await _run(_sysEventsChromeScript());
    if (se.ok) {
      const rows = _parseWindowRows(se.out);
      if (rows.length) {
        if (!browsers.includes("Google Chrome")) browsers.push("Google Chrome");
        for (const r of rows) tabs.push(r);
      }
    } else {
      errors.push({ browser: "Google Chrome (pid lane)", error: se.error });
    }
  }

  return { ok: true, tabs, browsers, errors };
}

/**
 * Find the user's already-open tab for a URL/origin.
 * Exact URL wins over same-origin; the shallowest window wins a tie so YOY
 * picks the user's front-most browser rather than a forgotten background one.
 */
function findUserTab(tabs, wantUrl) {
  if (!Array.isArray(tabs) || !wantUrl) return null;
  let target;
  try {
    target = new URL(wantUrl);
  } catch {
    return null;
  }
  const exact = [];
  const origin = [];
  for (const t of tabs) {
    if (!t || !t.url) continue;
    let u;
    try {
      u = new URL(t.url);
    } catch {
      continue;
    }
    if (u.href === target.href) exact.push(t);
    else if (u.origin === target.origin) origin.push(t);
  }
  const pool = exact.length ? exact : origin;
  if (!pool.length) return null;
  pool.sort((a, b) => a.windowIndex - b.windowIndex || a.tabIndex - b.tabIndex);
  return { hit: pool[0], exact: exact.length > 0 };
}

/** Summarise the desktop for the agent: which browsers, how many tabs each. */
function summarise(inv) {
  const byBrowser = new Map();
  for (const t of (inv && inv.tabs) || []) {
    byBrowser.set(t.browser, (byBrowser.get(t.browser) || 0) + 1);
  }
  return [...byBrowser.entries()].map(([browser, tabCount]) => ({ browser, tabCount }));
}

/**
 * Bring the tab the user already has open to the front.
 *
 * This is the actionable half of the lock-in law: once the governor has chosen
 * a user tab, the agent focuses THAT tab instead of spawning a duplicate. Page
 * state is untouched — only window order and the selected tab change.
 */
async function focusTab(tab) {
  if (tab && Number.isInteger(tab.pid) && tab.pid > 0 && tab.windowIndex) {
    return _focusByPid(tab);
  }
  if (!tab || !tab.browser || !tab.windowIndex || !tab.tabIndex) {
    return { ok: false, error: "bad-tab" };
  }
  const app = tab.browser;
  const select =
    app === SAFARI_APP
      ? `    set current tab of window 1 to tab ${tab.tabIndex} of window 1`
      : `    set active tab index of window 1 to ${tab.tabIndex}`;
  const script = [
    `if application "${app}" is running then`,
    `  tell application "${app}"`,
    `    set index of window ${tab.windowIndex} to 1`,
    select,
    "    activate",
    '    return "ok"',
    "  end tell",
    "end if",
    'return "not-running"',
  ].join("\n");

  const res = await _run(script);
  if (!res.ok) return { ok: false, error: res.error, tab };
  const out = String(res.out).trim();
  if (out !== "ok") return { ok: false, error: out || "focus-failed", tab };
  return {
    ok: true,
    tab,
    focused: { browser: app, windowIndex: tab.windowIndex, tabIndex: tab.tabIndex },
  };
}

module.exports = {
  inventory,
  findUserTab,
  focusTab,
  summarise,
  _parseRows,
  _parseWindowRows,
  CHROMIUM_APPS,
  SAFARI_APP,
};
