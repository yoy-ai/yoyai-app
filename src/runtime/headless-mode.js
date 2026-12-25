/**
 * headless-mode.js — single owner for "is this YOY instance a headless worker?".
 *
 * [2026-12-24 HEADLESS LANE, Boss directive] A headless instance (support worker /
 * HQ worker: build-config `headless: true`) has NO user and NO screen. It must use
 * YOY's own Playwright browser for everything web and must never touch the desk:
 * no Safari/Firefox AppleScript lane, no user-browser CDP lane, no desktop
 * automation, no app-control, no "open in desktop browser".
 *
 * Before this module the flag existed in exactly one place (window-init.js, to
 * hide the Electron window) and the SDK tool table had no idea: a headless worker
 * still received `safari_control`, `control_user_browser`, `automate_desktop`,
 * `control_any_app`, clipboard/a11y/mouse tools and `open_url` could launch the
 * OS default browser (Safari) — the exact "開 Safari 出嚟" eruptions on the minis.
 *
 * The env var is the runtime contract: main.js sets YOY_HEADLESS=1 at boot when
 * the HQ build config says headless:true (setHeadlessFromConfig below). window-init
 * and the tool lane gate both read it, so the two can never disagree.
 */
"use strict";

/** true when this process is a headless YOY instance. */
function isHeadless() {
  return process.env.YOY_HEADLESS === "1";
}

/**
 * Boot contract: derive YOY_HEADLESS from the HQ build config.
 * Mirrors window-init._isHeadless (env OR config.headless === true). Always
 * overwrites so an inherited env var from a parent shell cannot leak in.
 * @param {object|null} hqConfig
 * @returns {boolean} the resulting headless state
 */
function setHeadlessFromConfig(hqConfig) {
  const on = !!(hqConfig && hqConfig.headless === true);
  if (on) process.env.YOY_HEADLESS = "1";
  else delete process.env.YOY_HEADLESS;
  return on;
}

module.exports = { isHeadless, setHeadlessFromConfig };
