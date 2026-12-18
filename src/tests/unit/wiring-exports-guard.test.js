/**
 * wiring-exports-guard — every helper wired into a call site must actually be
 * exported by the module it is required from.
 *
 * Origin (2026-11-04/05 fleet outage): 0d8da1701 wired
 * `maybeResetProviderAffinity(...)` into select-model-entry.js and destructured
 * it from ./agent-helpers — but never added it to agent-helpers' module.exports.
 * Result: every selectModel() threw
 * "TypeError: maybeResetProviderAffinity is not a function", every AI turn
 * failed, and the whole fleet sat idle for a night. None of the 10,000+ tests
 * caught it because they exercise helpers directly, never the require path a
 * live agent takes. This file pins exactly that seam.
 */
const path = require("path");
const ROOT = path.resolve(__dirname, "../../..");

describe("wiring: call-site helpers are really exported", () => {
  it("agent-helpers exports everything select-model-entry destructures", () => {
    const helpers = require(path.join(ROOT, "src/runtime/sdk/agent-helpers"));
    const src = require("fs").readFileSync(path.join(ROOT, "src/runtime/sdk/select-model-entry.js"), "utf8");
    const m = src.match(/require\("\.\/agent-helpers"\)/);
    expect(m).toBeTruthy();
    const destructure = src.slice(0, m.index).match(/\{([^}]*)\}\s*=\s*$/s);
    expect(destructure).toBeTruthy();
    const names = destructure[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(typeof helpers[n], `agent-helpers.${n}`).not.toBe("undefined");
    }
  });

  it("the outage symbol specifically: maybeResetProviderAffinity is a function", () => {
    const helpers = require(path.join(ROOT, "src/runtime/sdk/agent-helpers"));
    expect(typeof helpers.maybeResetProviderAffinity).toBe("function");
  });
});
