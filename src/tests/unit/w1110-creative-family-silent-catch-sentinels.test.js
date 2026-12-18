import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// W1110 pin: creative-family silent-catch sentinels (12 findings -> 0)
// Files: creative-python-office-family (4) + creative-media-svg-family (4) + creative-diagram-family (4)
// Lane: fix/creative-family-silent-catch-w1110 (AME heartbeat 07:02)
const REPO = resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const TD = resolve(REPO, "src/tool-handlers");
const OFFICE = readFileSync(resolve(TD, "creative-python-office-family.js"), "utf8");
const SVG = readFileSync(resolve(TD, "creative-media-svg-family.js"), "utf8");
const DIAGRAM = readFileSync(resolve(TD, "creative-diagram-family.js"), "utf8");
// [T2 2026-11-16] the diagram family's audited fs boundary — owner of tmp-script cleanup.
const DIAGRAM_OWNER = readFileSync(resolve(TD, "diagram-fs.js"), "utf8");

describe("W1110 creative-family silent-catch sentinels", () => {
  it("B1: office filename-safe fallback catch declares optional intent", () => {
    expect(OFFICE).toMatch(
      /catch \(e\) \{[^]*?optional — filename-safe module unavailable[^]*?best-effort[^]*?safe to ignore/s,
    );
  });

  it("B2: office dedup pre-flight gate catch declares optional intent", () => {
    expect(OFFICE).toMatch(/catch \(_\) \{[^]*?optional — dedup pre-flight gate is best-effort[^]*?safe to ignore/s);
  });

  it("B3: office presentation dedup record catch declares optional intent", () => {
    expect(OFFICE).toMatch(/optional — dedup record after save is best-effort, safe to ignore/);
    // [2026-11-20 longfn 8.2] the two duplicated record-tails collapsed into ONE
    // owner (_officeSavedOutcome) — the sentinel now appears exactly once, and
    // any re-duplication (a second copy) turns this red again.
    expect((OFFICE.match(/optional — dedup record after save is best-effort, safe to ignore/g) || []).length).toBe(1);
  });

  it("B4: svg Inkscape + cairosvg fallback catches declare optional/expected intent", () => {
    expect(SVG).toMatch(/optional — Inkscape unavailable; expected fallback chain below, safe to ignore/);
    expect(SVG).toMatch(/optional — cairosvg unavailable; expected fallback to Pillow below, safe to ignore/);
  });

  it("B5: svg python-resolver + tmp-script + quality-gate catches declare optional/cleanup intent", () => {
    expect(SVG).toMatch(
      /optional — python-resolver unavailable; expected fallback to platform default python, safe to ignore/,
    );
    expect(SVG).toMatch(/cleanup — text-less PNG removal is best-effort, safe to ignore/);
  });

  it("B6: diagram cairosvg + tmp-script catches declare optional/cleanup intent", () => {
    // [T2 2026-11-16 re-anchor] The three inline tmp-script `try/unlink/catch` blocks are
    // gone from DIAGRAM: naming, writing and best-effort removal of a tmp .py now have a
    // single owner (src/tool-handlers/diagram-fs.js). The intent these sentinels protected
    // is unchanged and still asserted — cleanup must stay best-effort and must never throw
    // at the diagram path — so the assertion moves to the owner instead of being dropped.
    expect(DIAGRAM).toMatch(/optional — cairosvg unavailable; expected Pillow fallback below, safe to ignore/);
    expect(DIAGRAM).not.toMatch(/cleanup — tmp cairosvg script removal is best-effort/);
    expect(DIAGRAM).not.toMatch(/tmp Pillow script removal/);
    expect(DIAGRAM).not.toMatch(/tmp flatness-check script removal/);
    expect(DIAGRAM).toMatch(/dfs\.removeQuiet\(pyFile\)/);
    expect(DIAGRAM).toMatch(/dfs\.removeQuiet\(pillowPy\)/);
    expect(DIAGRAM).toMatch(/dfs\.removeQuiet\(tf\)/);
    // The single owner: best-effort by contract (boolean, never throws) — the reason the
    // three duplicated empty catches existed in the first place.
    expect(DIAGRAM_OWNER).toMatch(/function removeQuiet\(absPath\) \{/);
    expect(DIAGRAM_OWNER).toMatch(/return true;/);
    expect(DIAGRAM_OWNER).toMatch(/return false;/);
  });

  it("A1: real auditor subprocess reports zero findings in all 3 files", () => {
    let out = "";
    try {
      out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
        cwd: REPO,
        timeout: 120000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (err) {
      out = String(err.stdout || "");
    }
    const hits = out
      .split("\n")
      .filter(
        (l) =>
          /creative-python-office-family|creative-media-svg-family|creative-diagram-family/.test(l) &&
          /^\s+(EMPTY|SILENT)/.test(l),
      );
    expect(hits).toEqual([]);
  }, 150000);
});
