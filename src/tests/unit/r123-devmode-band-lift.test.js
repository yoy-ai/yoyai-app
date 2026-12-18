/**
 * r123 — [AME C522] screenshot devMode band lift pin
 *
 * Verbatim extraction of the DEV MODE TOOLS band (_buildAndDeploy) from
 * screenshot-dev-tools.js into screenshot-devmode-band.js. Locks:
 *   G1 dispatch parity — buildAndDeploy/_buildAndDeploy still land on the
 *      prototype via the ONE public mixin applyScreenshotDevMixin
 *   G2 locked-error behavior — standard product (devMode falsy) returns the
 *      exact locked error, and is idempotent under double-apply (behavior
 *      dispatch, not fn refs — C521 lesson)
 *   G3 literals gone — the assignment + gate error live only in the band file
 *   G4 literals present — band file carries them
 *   G5 band sizes — facade < 25,000B (r122 compat), band < 6,000B
 *   G6 single direction — band never requires the facade (no cycle)
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const FACADE = path.join(__dirname, "../../tool-handlers/screenshot-dev-tools.js");
const BAND = path.join(__dirname, "../../tool-handlers/screenshot-devmode-band.js");

const facadeSrc = fs.readFileSync(FACADE, "utf8");
const bandSrc = fs.readFileSync(BAND, "utf8");
const { applyScreenshotDevMixin } = require(FACADE);
const bandMod = require(BAND);

function mkHost() {
  class Host {
    constructor() {
      this.dataDir = "r123";
    }
  }
  applyScreenshotDevMixin(Host);
  return Host;
}

describe("r123 G1: dispatch parity after the lift", () => {
  it("buildAndDeploy/_buildAndDeploy land on the prototype via the public mixin", () => {
    const Host = mkHost();
    const need = ["buildAndDeploy", "_buildAndDeploy"];
    const missing = need.filter((m) => typeof Host.prototype[m] !== "function");
    expect(missing, "missing: " + missing.join(",")).toEqual([]);
  });
  it("band module exports its apply fn", () => {
    expect(typeof bandMod.applyScreenshotDevModeBandMixin).toBe("function");
  });
});

describe("r123 G2: locked-error behavior (standard product)", () => {
  it("devMode falsy => exact locked error object", async () => {
    const host = mkHost().prototype; // devMode unset => falsy
    const r = await host.buildAndDeploy({});
    expect(r).toEqual({
      success: false,
      error: "build_and_deploy requires devMode (HQ only).",
    });
  });
  it("double-apply keeps the gate working (idempotent reassign)", async () => {
    class H2 {
      constructor() {
        this.dataDir = "r123";
      }
    }
    applyScreenshotDevMixin(H2);
    applyScreenshotDevMixin(H2); // second apply
    const r = await new H2()._buildAndDeploy({});
    expect(r.success).toBe(false);
    expect(r.error).toContain("devMode (HQ only)");
  });
});

describe("r123 G3/G4: literal relocation", () => {
  const moved = [
    "_p.buildAndDeploy = _p._buildAndDeploy",
    '"build_and_deploy requires devMode (HQ only)."',
    "electron-builder",
  ];
  it("G3: band bodies are gone from the facade", () => {
    for (const lit of moved) expect(facadeSrc.includes(lit)).toBe(false);
  });
  it("G4: band bodies live in the band file", () => {
    for (const lit of moved) expect(bandSrc.includes(lit)).toBe(true);
  });
});

describe("r123 G5: band sizes", () => {
  it("facade < 25,000B and band < 6,000B", () => {
    expect(fs.statSync(FACADE).size).toBeLessThan(25000);
    expect(fs.statSync(BAND).size).toBeLessThan(6000);
  });
});

describe("r123 G6: single direction, no cycle", () => {
  it("band never requires the facade", () => {
    expect(bandSrc.includes('require("./screenshot-dev-tools")')).toBe(false);
    expect(bandSrc.includes("screenshot-dev-tools")).toBe(false);
  });
});
