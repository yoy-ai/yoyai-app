/**
 * headless-lane-gate.js — the ONE place that removes desk/OS lanes from a headless
 * YOY worker's tool table.
 *
 * [2026-12-24 HEADLESS LANE, Boss directive] "headless 係應該用返自己個 Playwright
 * only ... 唔應該用 Safari". A headless instance has no screen and no user, so
 * every lane that drives the desktop / the user's real browser is wrong for it:
 *
 *   • safari_control / firefox_control      — AppleScript into a real browser window
 *   • control_user_browser / web_attach_live — CDP into the user's real Chrome
 *   • automate_desktop + the desktop group   — mouse/keyboard/AX/clipboard/screens
 *   • control_any_app / use_app               — App Control drives installed apps
 *   • app_health (heal = `open -a <app>`)     — launches apps
 *
 * What STAYS: automate_browser → web_* (Playwright, YOY's own invisible browser).
 * The chatroom live browser card mirrors that lane, so the user can still watch
 * a headless worker's browser work.
 *
 * Also returns the lazy-arm names that must never arm on a headless instance, so
 * a hallucinated call to automate_desktop / control_user_browser / control_any_app
 * cannot inject the tools back in.
 */
"use strict";

const { isHeadless } = require("../headless-mode");

/** Tools that only make sense with a real desk / real user browser. */
const HEADLESS_DESKTOP_TOOLS = [
  // meta-tools whose whole purpose is the desk / the user's browser
  "automate_desktop",
  "control_user_browser",
  "control_any_app",
  "use_app",
  // real-browser AppleScript lanes
  "safari_control",
  "firefox_control",
  // desktop automation group (DESKTOP_AGENT_TOOLS keys)
  "press_key",
  "keyboard_type",
  "mouse_click",
  "mouse_scroll",
  "move_mouse",
  "mouse_drag",
  "focus_window",
  "get_windows",
  "fill_field",
  "get_mouse_position",
  "take_screenshot",
  "perceive",
  "a11y_snapshot",
  "a11y_find",
  "a11y_record",
  "a11y_replay",
  "get_system_overview",
  "desktop_sense",
  "app_health",
  "a11y_click",
  "desktop_agent",
  "desktop_verify",
  // clipboard is a desk affordance
  "clipboard_read",
  "clipboard_write",
];

/** Lazy arms that must stay disarmed on a headless instance. */
const HEADLESS_BLOCKED_ARMS = new Set(["automate_desktop", "desktop", "desktop_perception", "user_browser", "app"]);

/** Delete every desk lane from a live tool map (mutates and returns it). */
function applyHeadlessLaneGate(tools) {
  const out = tools || {};
  for (const name of HEADLESS_DESKTOP_TOOLS) {
    if (out[name]) delete out[name];
  }
  return out;
}

/** true when this arm name must not inject tools on a headless instance. */
function armBlockedForHeadless(toolName) {
  return HEADLESS_BLOCKED_ARMS.has(String(toolName || ""));
}

module.exports = {
  HEADLESS_DESKTOP_TOOLS,
  HEADLESS_BLOCKED_ARMS,
  applyHeadlessLaneGate,
  armBlockedForHeadless,
  isHeadless,
};
