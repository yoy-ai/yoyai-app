"use strict";
/**
 * Built-in Calculator harness — registration contract.
 * ─────────────────────────────────────────────────────────────────────────────
 * ROOT CAUSE (2026-12-19, audit): the 2026-08-25 dead-code sweep (c7c37b1da)
 * emptied `module.exports` in src/app-control/harnesses/calculator.js to `{}`.
 * AppControlEngine._buildHarnesses() registers a built-in harness by finding
 * its first function-valued export key:
 *
 *   const execKey = Object.keys(harness).find((k) => typeof harness[k] === "function");
 *   if (execKey) this._harnesses.set(id.capitalise(), harness[execKey]);
 *
 * With `{}` that find returned undefined, so the built-in Calculator harness
 * was silently never registered (`use_app {app:"Calculator"}` unavailable).
 *
 * This test pins the wiring contract without executing the harness (which
 * would spawn a real Calculator window).
 */
const path = require("path");

const HARNESS = path.join(__dirname, "..", "..", "app-control", "harnesses", "calculator.js");

describe("built-in Calculator harness registration contract", () => {
  const harness = require(HARNESS);

  it("exposes at least one function-valued export (what _buildHarnesses looks for)", () => {
    const execKey = Object.keys(harness).find((k) => typeof harness[k] === "function");
    expect(execKey).toBe("use_calculator");
  });

  it("keeps the use_calculator executor callable", () => {
    expect(typeof harness.use_calculator).toBe("function");
  });

  it("rejects a bad expression without spawning anything", async () => {
    const out = await harness.use_calculator({ expression: "2+2; rm -rf /" });
    expect(out).toContain("blocked for safety");
  });

  it("returns a message when no expression is given", async () => {
    const out = await harness.use_calculator({});
    expect(out).toContain("No expression provided");
  });
});
