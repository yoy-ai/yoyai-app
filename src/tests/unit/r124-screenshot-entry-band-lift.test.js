/**
 * r124 — [AME C523] screenshot entry bands lift pin
 *
 * Verbatim extraction of the entry bands (_takeScreenshot/_doTakeScreenshot/
 * _doTakeScreenshotRegion) from screenshot-dev-tools.js into
 * screenshot-entry-band.js. Locks:
 *   G1 dispatch parity — all 6 public+private entry methods still land on the
 *      prototype via the ONE public mixin applyScreenshotDevMixin
 *   G2 behavior — approval-cancel returns the exact error; the P3-161 hang
 *      branch rewrites the guard message (no 10s wait needed: stub the inner
 *      tier to throw the guard string directly)
 *   G3 literals gone — entry band bodies + the dead child_process require
 *      no longer live in the facade
 *   G4 literals present — they live in the band file
 *   G5 band sizes — facade < 6,000B, band < 19,000B
 *   G6 single direction — band never requires the facade (no cycle)
 *   G7 double-apply safety — mixin applies are idempotent (_p reassign)
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const FACADE = path.join(__dirname, "../../tool-handlers/screenshot-dev-tools.js");
const BAND = path.join(__dirname, "../../tool-handlers/screenshot-entry-band.js");

const facadeSrc = fs.readFileSync(FACADE, "utf8");
const bandSrc = fs.readFileSync(BAND, "utf8");
const { applyScreenshotDevMixin } = require(FACADE);
const bandMod = require(BAND);

function mkHost() {
  class Host {
    constructor() {
      this.dataDir = "r124";
    }
  }
  applyScreenshotDevMixin(Host);
  return Host;
}

describe("r124 G1: dispatch parity after the lift", () => {
  it("all 6 entry methods land on the prototype via the public mixin", () => {
    const Host = mkHost();
    const need = [
      "takeScreenshot",
      "_takeScreenshot",
      "doTakeScreenshot",
      "_doTakeScreenshot",
      "doTakeScreenshotRegion",
      "_doTakeScreenshotRegion",
    ];
    const missing = need.filter((m) => typeof Host.prototype[m] !== "function");
    expect(missing, "missing: " + missing.join(",")).toEqual([]);
  });
  it("band module exports its apply fn", () => {
    expect(typeof bandMod.applyScreenshotEntryBandMixin).toBe("function");
  });
});

describe("r124 G2: behavior (no electron needed)", () => {
  it("approval cancel => exact not-approved error", async () => {
    const host = mkHost().prototype;
    host.approvalCallback = async () => false;
    const r = await host.takeScreenshot({});
    expect(r).toEqual({
      success: false,
      error: "Screenshot cancelled — not approved by user.",
    });
  });
  it("P3-161 hang branch rewrites the guard message (stubbed tier)", async () => {
    const Host = mkHost();
    const host = new Host();
    host._doTakeScreenshot = async () => {
      throw new Error("Screenshot unavailable in the current context.");
    };
    const r = await host.takeScreenshot({});
    expect(r.success).toBe(false);
    expect(r.error).toContain("take_screenshot HUNG for 10s and was abandoned");
    expect(r.error).toContain("do NOT retry it this turn");
  });
});

describe("r124 G3/G4: literal relocation", () => {
  const moved = [
    "_p.takeScreenshot = _p._takeScreenshot",
    '"Screenshot cancelled — not approved by user."',
    "SCREENSHOT_TIMEOUT_MS = 10000",
    'const _regionKeys = ["x", "y", "width", "height", "scale", "grid", "app", "dpr"];',
    "LOGICAL→PHYSICAL MAPPING",
  ];
  it("G3: entry band bodies are gone from the facade", () => {
    for (const lit of moved) expect(facadeSrc.includes(lit)).toBe(false);
  });
  it("G3b: dead child_process require cleaned from the facade", () => {
    expect(facadeSrc.includes('require("child_process")')).toBe(false);
  });
  it("G4: entry band bodies live in the band file", () => {
    for (const lit of moved) expect(bandSrc.includes(lit)).toBe(true);
  });
});

describe("r124 G5: band sizes", () => {
  // [2026-12-12] band bracket re-pinned 18000->19000: the headless display
  // guard on the nut.js capture tier of _doTakeScreenshot (same fault class as
  // the #5092 action-verifier guard) took band 17939->17992B, leaving 8 bytes.
  it("facade < 6,000B and band < 19,000B", () => {
    expect(fs.statSync(FACADE).size).toBeLessThan(6000);
    expect(fs.statSync(BAND).size).toBeLessThan(19000);
  });
});

describe("r124 G6/G7: direction + idempotency", () => {
  it("band never requires the facade (no cycle)", () => {
    expect(bandSrc.includes("screenshot-dev-tools")).toBe(false);
  });
  it("double-apply keeps every entry method dispatchable", async () => {
    class H2 {
      constructor() {
        this.dataDir = "r124";
      }
    }
    applyScreenshotDevMixin(H2);
    applyScreenshotDevMixin(H2);
    const host = new H2();
    host.approvalCallback = async () => false;
    const r = await host.takeScreenshot({});
    expect(r.success).toBe(false);
  });
});
