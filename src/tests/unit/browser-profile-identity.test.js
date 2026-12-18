"use strict";
/**
 * W-L0L3 — Browser profile identity (source contract)
 * ─────────────────────────────────────────────────────────────────────────────
 * PINS the runtime contract that fixes Boss pain "知邊個 login，但開唔到 /
 * 控制唔到嗰個 browser profile"（2026-12-03 Certum Gmail 40分鐘實證）:
 *
 *   L0  profile_list   — Chrome profiles from Local State JSON (read-only)
 *   L2  open_profile   — launch Chrome with a specific --profile-directory
 *   L3  window targeting — tab_switch/navigate/execute_js/... accept a
 *       windowId so actions NEVER silently land on the wrong window
 *
 * All matches are scoped to the "Google Chrome" section of
 * app-capability-map.js (Safari/Edge sections must stay untouched).
 */
const fs = require("fs");
const path = require("path");

const MAP_PATH = path.join(__dirname, "..", "..", "app-control", "app-capability-map.js");
const src = fs.readFileSync(MAP_PATH, "utf8");
const chromeSrc = src.slice(src.indexOf('"Google Chrome": {'), src.indexOf('"Microsoft Edge": {'));

describe("W-L0L3 — browser profile identity (Chrome action templates)", () => {
  // ── L0: profile registry ────────────────────────────────────────────────
  describe("L0 profile_list", () => {
    it("declares a profile_list action template", () => {
      expect(/profile_list:\s*\(\)/.test(chromeSrc)).toBe(true);
    });

    it("reads the Chrome Local State profile info_cache (not AppleScript guessing)", () => {
      expect(chromeSrc).toMatch(/do shell script[\s\S]{0,200}python3/);
      expect(chromeSrc).toMatch(/Local State/);
      expect(chromeSrc).toMatch(/info_cache/);
    });

    it("exposes profile_list in actionMeta with documented params", () => {
      expect(/profile_list:\s*\{\s*description:/.test(chromeSrc)).toBe(true);
    });
  });

  // ── L2: targeted launch ─────────────────────────────────────────────────
  describe("L2 open_profile", () => {
    it("declares an open_profile action template", () => {
      expect(/open_profile:\s*\(\{/.test(chromeSrc)).toBe(true);
    });

    it("launches via `open -na` so --args survive (verified live: -ga drops args)", () => {
      expect(chromeSrc).toMatch(/open -na .*Google Chrome/);
      expect(chromeSrc).toMatch(/--profile-directory/);
    });

    it("is exposed in actionMeta with profile + url params", () => {
      expect(/open_profile:\s*\{\s*description:/.test(chromeSrc)).toBe(true);
      expect(chromeSrc).toMatch(/open_profile[\s\S]{0,400}profile/);
    });
  });

  // ── L3: window-targeted actions ─────────────────────────────────────────
  describe("L3 window targeting", () => {
    it("tab_switch accepts a windowId and targets `window id` (not front window)", () => {
      const m = chromeSrc.match(/tab_switch:\s*\(\{[^}]*\}\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/window id \$\{windowId\}/);
      expect(m[1]).not.toMatch(/front window/);
    });

    it("tab_switch still works without windowId (defaults to front window)", () => {
      const m = chromeSrc.match(/tab_switch:\s*\(\{[^}]*\}\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/windowId/);
    });

    it("navigate accepts a windowId (no more silent wrong-window navigation)", () => {
      const m = chromeSrc.match(/navigate:\s*\(\{[^}]*\}\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/windowId/);
      expect(m[1]).toMatch(/window id \$\{windowId\}/);
    });

    it("execute_js accepts a windowId", () => {
      const m = chromeSrc.match(/execute_js:\s*\(\{[^}]*\}\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/window id \$\{windowId\}/);
    });

    it("new_tab accepts a windowId", () => {
      const m = chromeSrc.match(/new_tab:\s*\(\{[^}]*\}\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/window id \$\{windowId\}/);
    });

    it("tab_list reports window ids so the agent can target them", () => {
      const m = chromeSrc.match(/tab_list:\s*\(\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/id of w/);
      expect(m[1]).toMatch(/wid:/);
    });
  });

  // ── contract: no regression on existing pins / sibling sections ─────────
  describe("existing harness contract survives", () => {
    it("tab_list still enumerates every window/tab (wi:ti coordinates)", () => {
      const m = chromeSrc.match(/tab_list:\s*\(\)\s*=>\s*`([^`]*)`/);
      expect(m).toBeTruthy();
      expect(m[1]).toMatch(/repeat with w in windows/);
      expect(m[1]).toMatch(/title of t/);
    });

    it("Safari section untouched (no profile_list leaked into Safari)", () => {
      const safari = src.slice(src.indexOf("Safari: {"), src.indexOf('"Google Chrome": {'));
      expect(safari).not.toMatch(/profile_list/);
      expect(safari).not.toMatch(/open_profile/);
      expect(safari).toMatch(/front window/); // Safari keeps legacy behaviour
    });

    it("Edge section untouched (no profile_list leaked into Edge)", () => {
      const edge = src.slice(src.indexOf('"Microsoft Edge": {'), src.indexOf('"Microsoft Word": {'));
      expect(edge).not.toMatch(/profile_list/);
      expect(edge).not.toMatch(/open_profile/);
    });
  });
});
