/**
 * r122 — [AME C521] screenshot capture-engine lift pin
 *
 * Verbatim extraction of the capture-engine band from screenshot-dev-tools.js
 * into screenshot-capture-engine.js (W106 logical screen / W96 region crop /
 * P3-140 native tier / P3-161 tier budgets / window rect / grid SVG / silent
 * frames / P3-81 wording helper). Locks:
 *   G1 dispatch parity — all pre-lift prototype methods still reachable via
 *      the ONE public mixin apply (engine self-applies inside it)
 *   G2 engine module shape — apply + wording-contract helper exported
 *   G3 literals gone — engine bodies no longer live in the facade file
 *   G4 literals present — they live in the engine file
 *   G5 band sizes — facade shrunk, engine bounded
 *   G6 single direction — engine never requires the facade (no cycle)
 *   G7 double-apply safety — mixin applies are idempotent (_p reassign)
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const MAIN = path.join(__dirname, "../../tool-handlers/screenshot-dev-tools.js");
const ENGINE = path.join(__dirname, "../../tool-handlers/screenshot-capture-engine.js");

const { applyScreenshotDevMixin } = require(MAIN);
const engineMod = require(ENGINE);

function mkHost() {
  class Host {
    constructor() {
      this.dataDir = "r122";
    }
  }
  applyScreenshotDevMixin(Host);
  return Host;
}

describe("r122 G1: dispatch parity after the lift", () => {
  it("every capture-engine method lands on the prototype via the public mixin", () => {
    const Host = mkHost();
    const need = [
      "takeScreenshot",
      "_takeScreenshot",
      "doTakeScreenshot",
      "_doTakeScreenshot",
      "doTakeScreenshotRegion",
      "_doTakeScreenshotRegion",
      "detectLogicalScreen",
      "_detectLogicalScreen",
      "runCaptureTier",
      "_runCaptureTier",
      "_describeCaptureTiers",
      "captureFullNative",
      "_captureFullNative",
      "resolveWindowRect",
      "_resolveWindowRect",
      "buildGridSvg",
      "_buildGridSvg",
      "captureScreenFrameSilent",
      "_captureScreenFrameSilent",
      "_nativeScreenCapture",
      "_describeEmptyScreenSources",
      "_countCapturableWindows",
      "_screenRecordingStatus",
      "_nativeTierAllowed",
      "buildAndDeploy",
      "_buildAndDeploy",
    ];
    const missing = need.filter((m) => typeof Host.prototype[m] !== "function");
    expect(missing, "missing: " + missing.join(",")).toEqual([]);
  });
});

describe("r122 G2: engine module shape", () => {
  it("exports the apply fn and the P3-81 wording-contract helper", () => {
    expect(typeof engineMod.applyScreenshotCaptureEngineMixin).toBe("function");
    expect(typeof engineMod._emptyScreenSourcesMessage).toBe("function");
    expect(engineMod._emptyScreenSourcesMessage(0, {})).toMatch(/ZERO capturable displays/);
  });
});

describe("r122 G3/G4: literal relocation", () => {
  const mainSrc = fs.readFileSync(MAIN, "utf8");
  const engSrc = fs.readFileSync(ENGINE, "utf8");
  // (doTakeScreenshotRegion stays in the facade — band 2, before the W106 banner)
  const moved = [
    "_p.detectLogicalScreen",
    "_p.captureFullNative",
    "_p.buildGridSvg",
    "_p.captureScreenFrameSilent",
    "_p.resolveWindowRect",
    "_p.runCaptureTier",
    "const CAPTURE_TIER_MS",
    "function _emptyScreenSourcesMessage",
  ];
  it("G3: engine bodies are gone from the facade", () => {
    for (const lit of moved) expect(mainSrc.includes(lit)).toBe(false);
  });
  it("G4: engine bodies live in the engine file", () => {
    for (const lit of moved) expect(engSrc.includes(lit)).toBe(true);
  });
});

describe("r122 G5: band sizes", () => {
  it("facade < 25,000B and engine < 25,000B", () => {
    // [seam-14] engine bracket re-pinned 21000->24000 (C997): sanctioned W1109
    // commit 81a5cb4cb (PR #1557, 6 invisible degradations -> bounded redacted
    // trail) took engine 20726->22898B; lift commit e8899b377 pinned 21000 at
    // 20726B. G1-G4/G6/G7 all green (dispatch parity, relocation, no cycle).
    // [2026-12-12] engine bracket re-pinned 24000->25000: the headless display
    // guard on the two nut.js capture tiers (helper + trail reason, same fault
    // class as the #5092 action-verifier guard) took engine 23377->24323B.
    expect(fs.statSync(MAIN).size).toBeLessThan(25000);
    expect(fs.statSync(ENGINE).size).toBeLessThan(25000);
  });
});

describe("r122 G6: single direction (no require cycle)", () => {
  it("engine never requires the facade", () => {
    expect(fs.readFileSync(ENGINE, "utf8").includes("screenshot-dev-tools")).toBe(false);
  });
});

describe("r122 G7: double-apply safety", () => {
  it("re-applying the mixin keeps every engine entry point dispatchable", () => {
    const Host = mkHost();
    applyScreenshotDevMixin(Host); // second apply — must not corrupt the prototype
    const probe = ["_captureFullNative", "_detectLogicalScreen", "captureScreenFrameSilent"];
    for (const m of probe) expect(typeof Host.prototype[m]).toBe("function");
    // cheap pure dispatch still works after double apply
    const h = new Host();
    expect(String(h._describeCaptureTiers([]))).toBe("no capture tier was attempted");
    expect(h._buildGridSvg(4, 4, 0, 0, 4, 4, 1)).toMatch(/<svg/);
  });
});
