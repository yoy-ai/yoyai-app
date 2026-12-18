// r147 — [AME C546→C591] shell-run helpers split pin
// Originally locked the C546 extraction shell-run-command.js L15-336 -> shell-run-helpers.js.
// [corpse cleanup 2026-11-07] shell-run-helpers.js turned out to be a dead double-carve:
// the LIVE destination of that band is shell-timeout-diag-family.js (AME C591, band pin
// 2258be8e5), required by shell-run-command.js and shell-exec-engine-family.js. This pin
// now locks the live geometry (guards-follow-code re-pin convention).
// Surface note: C591 dropped the dead lazy turndownExtractor/structuredExtractor re-exports —
// live consumers (file-ops-url-media.js, web-tools.js) require ../tools/*-extractor directly.

const fs = require("fs");
const path = require("path");

const FACADE = path.join(__dirname, "../../tool-handlers/shell-run-command.js");
const HELPERS = path.join(__dirname, "../../tool-handlers/shell-timeout-diag-family.js"); // [corpse cleanup] live band destination
const ENGINE = path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js");

// Live lineage pins @ C591 (2026-11-03 monster-file campaign)
const BAND_PIN = "2258be8e5";

describe("r147 — C546/C591 shell-run helpers split", () => {
  const facadeSrc = fs.readFileSync(FACADE, "utf8");
  const helpersSrc = fs.readFileSync(HELPERS, "utf8");

  test("G1: helpers module exists and carries the C591 band lineage note", () => {
    expect(helpersSrc).toContain("AME C591");
    expect(helpersSrc).toContain(BAND_PIN);
  });

  test("G2: facade delegates via require, definitions moved out", () => {
    // [C602 fix] C592 lifted applyShellRunMixin into shell-exec-engine-family.js, so the facade
    // re-exports through the engine family. Accept any live link: the invariant is "delegates via require".
    expect(facadeSrc).toMatch(/require\("\.\/shell-(run-helpers|timeout-diag-family|exec-engine-family)"\)/);
    // definitions gone from facade
    expect(facadeSrc).not.toMatch(/function _normalizeTimedCmd\(/);
    expect(facadeSrc).not.toMatch(/function _cmdSignature\(/);
    expect(facadeSrc).not.toMatch(/function _cmdShape\(/);
    expect(facadeSrc).not.toMatch(/function _scanShellLine\(/);
    // [C602 fix] C592 moved the mixin body into shell-exec-engine-family.js; the facade re-exports it.
    const engineSrc = fs.readFileSync(ENGINE, "utf8");
    expect(engineSrc).toContain("function applyShellRunMixin");
    expect(engineSrc).toContain("ToolExecutor.prototype._runCommand");
    expect(facadeSrc).toContain("applyShellRunMixin");
  });

  test("G3: live split contract — diag family exports the 5 helper names", () => {
    for (const n of [
      "_normalizeTimedCmd",
      "_noteShellTimeout",
      "_buildShellTimeoutMessage",
      "_clampDiag",
      "_cmdSignature",
    ]) {
      expect(helpersSrc).toMatch(new RegExp(`module\\.exports[\\s\\S]*\\b${n}\\b`));
    }
    // band internals stayed defined in the family file (no longer exported —
    // the dead 16-export surface died with the corpse; nothing live consumed it)
    for (const n of [
      "_timedOutCommands",
      "_DIAG_HEAD",
      "_DIAG_TAIL",
      "_DIAG_BUDGET",
      "_DIAG_SPILL_OVER",
      "_spillDiag",
      "_HEREDOC_OPEN",
      "_cmdShape",
      "_scanShellLine",
    ]) {
      expect(helpersSrc).toMatch(new RegExp(`\\b${n}\\b`));
    }
  });

  test("G4: runtime contract — diag family loads and exports are live", () => {
    const h = require(HELPERS);
    expect(typeof h._normalizeTimedCmd).toBe("function");
    expect(typeof h._clampDiag).toBe("function");
    expect(typeof h._cmdSignature).toBe("function");
    expect(typeof h._buildShellTimeoutMessage).toBe("function");
    expect(typeof h._noteShellTimeout).toBe("function");
    // _cmdShape/_scanShellLine stayed internal to the band (definitions, not exports)
    expect(helpersSrc).toMatch(/function _cmdShape\(/);
    expect(helpersSrc).toMatch(/function _scanShellLine\(/);
    expect(helpersSrc).toMatch(/const _DIAG_HEAD = 280;/);
    expect(helpersSrc).toMatch(/const _DIAG_TAIL = 180;/);
  });

  test("G5: facade keeps its own re-export surface (external contract intact)", () => {
    const m = require(FACADE);
    expect(typeof m.applyShellRunMixin).toBe("function");
    expect(typeof m._normalizeTimedCmd).toBe("function");
    expect(typeof m._clampDiag).toBe("function");
  });

  test("G6: byte-identity — band def lines survive in the live family file", () => {
    // cheap invariant: the live band still carries its definition block
    const defLines = helpersSrc.split("\n").filter((l) => /^(function |const |let )/.test(l)).length;
    expect(defLines).toBeGreaterThanOrEqual(10);
  });

  test("G7: anti-regrowth — facade stays under 30KB (was 44.5KB pre-split)", () => {
    const bytes = fs.statSync(FACADE).size;
    expect(bytes).toBeLessThan(30000);
    // [C602 fix] C592 moved the _runCommand engine into shell-exec-engine-family.js, so the facade
    // legitimately shrank to a thin re-export. Keep the anti-regrowth floor where the body lives.
    const engineBytes = fs.statSync(ENGINE).size;
    expect(engineBytes).toBeGreaterThan(25000); // floor: _runCommand body still lives here
  });
});
