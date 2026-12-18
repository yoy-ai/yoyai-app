/**
 * r158 — engine.js tool-family split guard (AME Cycle 635)
 * Split lineage: engine.js was 896L; the tool-execution family
 * (_sanitizeToolResultForModel L646-668 / _executeTool L670-746 /
 * _getAvailableTools L748-765) carved byte-verbatim to
 * ai/engine-tool-methods.js, prototype-wired via applyEngineToolMethods
 * (house style cf. C32 yoy-link-device-methods). Bodies must never
 * silently drift from the pinned base 42b304c97.
 *
 * 2026-11-30: runtime `git show 42b304c97:src/ai/engine.js` replaced by
 * the machine-extracted fixture src/tests/fixtures/r158-r205-lineage-fixture.json
 * (sha256-verified per blob and per hunk; fails LOUD when missing/corrupt).
 * Regenerate: node scripts/gen-r158-r205-fixture.cjs (from a clone that
 * still holds the objects). Rationale: shallow/partial clones die with
 * "fatal: invalid object name" at runtime — main was only green on
 * machines holding the objects (same latent class as r54 #4819).
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const ENGINE = path.join(ROOT, "ai", "engine.js");
const METHODS = path.join(ROOT, "ai", "engine-tool-methods.js");
const BASE = "42b304c97";

const norm = (s) => s.replace(/\r\n/g, "\n");

describe("r158: engine tool-family split (C635)", () => {
  const { orig } = require("./_r158-fixture-loader");
  const origLines = orig.split("\n");
  const methods = norm(fs.readFileSync(METHODS, "utf8"));
  const engine = norm(fs.readFileSync(ENGINE, "utf8"));

  it("G1: _executeTool body byte-verbatim from base L671-745", () => {
    expect(methods).toContain(origLines.slice(670, 745).join("\n"));
  });

  it("G2: _sanitizeToolResultForModel body byte-verbatim from base L647-667", () => {
    expect(methods).toContain(origLines.slice(646, 667).join("\n"));
  });

  it("G3: _getAvailableTools body byte-verbatim from base L749-764", () => {
    expect(methods).toContain(origLines.slice(748, 764).join("\n"));
  });

  it("G4: engine.js wired — require + apply, no duplicate SLOW_TOOLS body", () => {
    expect(engine).toContain('require("./engine-tool-methods")');
    expect(engine).toContain("applyEngineToolMethods(AIEngine);");
    expect(engine).not.toContain("const SLOW_TOOLS = new Set");
  });

  it("G5: engine.js under the 815-line monster red line (re-anchored 2026-11-11: #1698 W1110 Anthropic cache-accounting fix grew engine 794→810L; measured on merged main, branch prod-parity 0)", () => {
    expect(engine.split("\n").length).toBeLessThanOrEqual(815);
  });

  it("G6: live prototype wiring — methods callable on AIEngine", () => {
    const { AIEngine } = require(ENGINE);
    expect(typeof AIEngine.prototype._executeTool).toBe("function");
    expect(typeof AIEngine.prototype._getAvailableTools).toBe("function");
    expect(typeof AIEngine.prototype._sanitizeToolResultForModel).toBe("function");
    const e = new AIEngine({ dataDir: "/tmp/r158" });
    expect(e._getAvailableTools()).toEqual([]);
  });
});
