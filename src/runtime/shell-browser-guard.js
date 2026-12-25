/**
 * shell-browser-guard.js — [2026-12-24 LANE-WORKFLOW, Boss directive]
 *
 * Browser work has two lanes: the YOY backend Playwright lane (automate_browser →
 * web_*) and the user lane (control_user_browser). Both consult the TabGovernor /
 * session-reuse code, so repeated work reuses the same window and tab.
 *
 * A shell command that launches a browser (`open -a Safari …`, `open https://…`,
 * `open location "…"` in osascript) bypasses ALL of that: it pops a new window or
 * tab on the user's screen every time, steals focus, and leaves no audit trail.
 * Measured 2026-12-24: 32 ad-hoc ssl*.applescript/swift files in one agent's
 * workspace drove Safari directly and left a stack of duplicate tabs.
 *
 * So: refuse the shell launch and name the lane to use instead. This is the same
 * shape as the x-apple.systempreferences: deep-link guard (2026-11-09).
 *
 * Kill switch: YOY_ALLOW_SHELL_BROWSER=1 (dev/debug only).
 */
"use strict";

// `open -a Safari` / `open -a "Google Chrome"` / `open -b com.apple.Safari`
const OPEN_BROWSER_APP =
  /(?:^|[;&|]\s*|\$\(\s*)\bopen\s+(?:-a\s+["']?(?:Safari|Google\s+Chrome|Firefox|Microsoft\s+Edge|Brave\s+Browser|Chromium)\b|-b\s+["']?(?:com\.apple\.Safari|com\.google\.Chrome|org\.mozilla\.firefox|com\.microsoft\.edgemac)\b)/i;

// `open https://…` / `open -a Safari https://…` / `open -g "https://…"` — default browser = Safari on macOS
const OPEN_URL = /(?:^|[;&|]\s*|\$\(\s*)\bopen(?:\s+-[a-zA-Z]+(?:\s+\S+)?)*\s+["']?https?:\/\//i;

// AppleScript navigating a real browser: `open location "…"` or `tell application "Safari" … set URL of …`
const APPLESCRIPT_NAV =
  /\bopen\s+location\s+["']?https?:\/\/|tell\s+application\s+["']?(?:Safari|Google\s+Chrome)["']?[^\n]{0,240}?(?:set\s+URL\s+of|open\s+location)/i;

const BLOCK_MESSAGE =
  "Blocked: launching the user's browser from shell_exec bypasses the browser lanes — it opens a new " +
  "window/tab, steals focus, and skips tab reuse.\n" +
  "Use the same workflow as every other web action:\n" +
  "  • reading / research → automate_browser (YOY backend Playwright; web_navigate / web_get_text — no window)\n" +
  "  • authenticated / user's real browser → control_user_browser first, then web_* (user lane)\n" +
  "  • just fetching a page → open_url\n" +
  "If a browser tab is genuinely needed on the user's screen, ask the user — do not launch it from shell.";

/**
 * @param {string} cmd
 * @returns {{success:false, blocked:true, error:string}|null} null = allowed
 */
function checkShellBrowserLaunch(cmd) {
  try {
    if (String(process.env.YOY_ALLOW_SHELL_BROWSER || "") === "1") return null;
    const c = String(cmd || "");
    if (!c) return null;
    if (OPEN_BROWSER_APP.test(c) || OPEN_URL.test(c) || APPLESCRIPT_NAV.test(c)) {
      return { success: false, blocked: true, error: BLOCK_MESSAGE };
    }
    return null;
  } catch (_) {
    // fail-open by design: a broken regex must never break shell_exec
    return null;
  }
}

module.exports = { checkShellBrowserLaunch, BLOCK_MESSAGE };
