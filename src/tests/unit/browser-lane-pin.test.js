"use strict";
/**
 * [2026-12-24 LANE-PIN] The browser meta-tools must PIN the lane they declare.
 *
 * Context: DUAL-TRACK keeps `automate_browser` exposed in browserMode="user", but
 * _webBrowser routed purely off security.browserMode — so activating the backend
 * lane still drove the user's real Chrome ("fighting over the browser", Boss
 * 2026-12-24). Exposure alone was cosmetic. These pins fail if the pin goes away.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("LANE-PIN 1: _webBrowser honours the declared lane over security.browserMode", () => {
  const src = read("src/tool-handlers/web-tools.js");
  expect(src).toMatch(/prototype\.setBrowserLanePin\s*=/);
  expect(src).toMatch(/const _pin\s*=\s*this\._browserLanePin/);
  // [2026-12-24 LANE-FIX] no pin falls back to the SAVED setting, then "isolated".
  // The pin still wins (LANE-WORKFLOW) — but the user's Security-tab choice must
  // not be silently dropped, or the agent drives a blank backend browser and
  // reports "no tabs / not logged in" while the UI says "My Browser".
  expect(src).toMatch(/const browserMode = _pin \|\| sec\.browserMode \|\| "isolated"/);
  expect(src).not.toMatch(/const browserMode = _pin \|\| "isolated"/);
});

test("LANE-PIN 2: automate_browser pins the YOY headless lane", () => {
  const src = read("src/runtime/sdk/tools/tool-tables-tier.js");
  const i = src.indexOf("const automateBrowser = {");
  expect(i).toBeGreaterThan(0);
  expect(src.slice(i, i + 5000)).toMatch(/setBrowserLanePin\("yoy"\)/);
});

test("LANE-PIN 3: control_user_browser pins the user lane (symmetric)", () => {
  const src = read("src/runtime/sdk/tools/tool-tables-agents.js");
  const i = src.indexOf("const controlUserBrowser = {");
  expect(i).toBeGreaterThan(0);
  expect(src.slice(i, i + 3000)).toMatch(/setBrowserLanePin\("user"\)/);
});
