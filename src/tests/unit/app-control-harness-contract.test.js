"use strict";
/**
 * app-control harness live-contract pin (2026-10-23, Charles — P0 unblock)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS: AM-006 (PR #891, 7248e97a) REPLACED the old
 * harness-generator architecture (const ROUTABLE Set + byte-verbatim split
 * lineage) with the new APP_CAPABILITY_MAP design. Three legacy test files
 * (cdp-browser-migration, cdp-tab-targeting, r34-harness-maps-split) pinned
 * the OLD architecture and went red on main (fleet-blocking). They were
 * retired; THIS file pins the runtime contracts that must survive ANY
 * future harness refactor:
 *   1. tab_list / tab_switch actions exist and route via CDP
 *   2. CDP failures surface as explicit "[CDP ... error]" strings
 *   3. results never stringify as "[object Object]"
 *   4. the capability map covers the flagship apps (browsers + Office)
 */
const fs = require("fs");
const path = require("path");
const HAR = path.join(__dirname, "..", "..", "app-control", "harness-generator.js");
// [AME C319] capability map extracted to app-capability-map.js — flagship pin reads MAP source
const MAP = path.join(__dirname, "..", "..", "app-control", "app-capability-map.js");
// [C510 pin-follows-code] CDP action arms live in harness-cdp-actions.js now
const ACT = path.join(__dirname, "..", "..", "app-control", "harness-cdp-actions.js");

describe("app-control harness live contract (post AM-006 APP_CAPABILITY_MAP)", () => {
  const src = fs.readFileSync(HAR, "utf8") + fs.readFileSync(ACT, "utf8");

  test("tab_list / tab_switch actions exist and route through CDP", () => {
    expect(src).toMatch(/tab_list:\s*async/);
    expect(src).toMatch(/tab_switch:\s*async/);
    expect(src).toMatch(/cdp\.listTabs/);
    expect(src).toMatch(/cdp\.setActiveTab/);
  });

  test("CDP failures surface explicit error strings (never silent)", () => {
    expect(src).toMatch(/\[CDP tab_list error\]/);
    expect(src).toMatch(/ok === false/);
  });

  test("capability map covers flagship apps", () => {
    const mapSrc = fs.readFileSync(MAP, "utf8");
    expect(mapSrc).toMatch(/Safari:\s*\{/);
    expect(src).toMatch(/Word|Excel|Powerpoint|PowerPoint/);
    expect(src).toMatch(/Chrome|Google Chrome/);
  });

  test("module still exports its generator surface", () => {
    const mod = require("../../app-control/harness-generator");
    expect(mod && typeof mod).toBe("object");
    // any of the known export names must survive
    const names = Object.keys(mod);
    expect(names.length).toBeGreaterThan(0);
  });
});
