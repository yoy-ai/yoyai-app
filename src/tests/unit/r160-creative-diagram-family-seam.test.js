/**
 * r160 — creative-diagram-family DIAGRAM seam guard (AME u258 seam-1)
 *
 * u258 lifted `_createDiagram` (100L / 4445B, byte-verbatim) out of
 * creative-diagram-family.js into creative-diagram-family-diagram.js using the
 * R99 wrapper + stub pattern: the new part re-attaches the method to
 * ToolExecutor.prototype, the host keeps a single delegation require, so the
 * public surface `applyDiagramFamily(ToolExecutor)` never changes.
 *
 * Six gates. Everything is content-anchored: no line numbers, no byte bands on
 * the host content beyond the 800-NONEMPTY ceiling that defines "monster".
 */
const fs = require("fs");
const path = require("path");
const REPO = path.resolve(__dirname, "../../..");

const HOST = "src/tool-handlers/creative-diagram-family.js";
const PART = "src/tool-handlers/creative-diagram-family-diagram.js";

function read(f) {
  return fs.readFileSync(path.join(REPO, f), "utf8");
}
function nonEmptyLines(t) {
  return t.split("\n").filter((l) => l.trim() !== "").length;
}

describe("r160 u258 creative-diagram-family diagram seam", () => {
  test("G1 method moved: part declares _createDiagram, family host does not", () => {
    const host = read(HOST);
    const part = read(PART);
    expect(part).toContain("ToolExecutor.prototype._createDiagram = async function");
    expect(host).not.toContain("prototype._createDiagram =");
  });

  test("G2 delegation wiring: wrapper invoked in factory, public surface unchanged", () => {
    const host = read(HOST);
    expect(host).toContain(
      'require("./creative-diagram-family-diagram").applyCreativeDiagramDiagramFamily(ToolExecutor)',
    );
    expect(host).toContain("function applyDiagramFamily(ToolExecutor)");
    expect(host).toContain("module.exports = { applyDiagramFamily }");
    const part = read(PART);
    expect(part).toContain("function applyCreativeDiagramDiagramFamily(ToolExecutor)");
    expect(part).toContain("module.exports = { applyCreativeDiagramDiagramFamily }");
  });

  test("G3 real lift, not a copy: 6 distinctive zone statements live only in the part", () => {
    const host = read(HOST);
    const part = read(PART);
    const MARKERS = [
      "ToolExecutor.prototype._createDiagram = async function (args) {",
      "mermaidSrc = this._styleMermaidTheme(mermaidSrc);",
      'logger.info("[create_diagram] Found mmdc via direct fallback:", _directPath);',
      "if (!_r2.ok) return { success: false, error: _r2.error || _r2.stderr };",
      'require("../runtime/diagram-delivery").deliverDiagramFile(_r2.outputPath, _out2);',
      'await this._notifyFileSaved(_out2, require("path").basename(_out2));',
    ];
    for (const m of MARKERS) {
      expect(part, "marker must live in the part: " + m).toContain(m);
      expect(host, "marker must be gone from the family host: " + m).not.toContain(m);
    }
  });

  test("G4 band isolation: part pulls no CJK/diagram sibling module deps, keeps lazy logger", () => {
    const part = read(PART);
    for (const banned of [
      "_dgmCharEm",
      "_dgmWrapText",
      "_dgmWrap(",
      "withUtf8Cookie",
      "child_process",
      "_svgToPngViaQlmanage",
      "_createDiagramDrawio",
    ]) {
      expect(part, "part must not depend on " + banned).not.toContain(banned);
    }
    const above = part.split("function applyCreativeDiagramDiagramFamily")[0];
    expect(above).toContain("logger = console");
    expect((above.match(/require\(/g) || []).length).toBe(1);
  });

  test("G5 runtime wiring: applying the host still yields callable prototype methods", () => {
    const { applyDiagramFamily } = require(path.join(REPO, HOST));
    function FakeTE() {}
    applyDiagramFamily(FakeTE);
    expect(typeof FakeTE.prototype._createDiagram).toBe("function");
    // siblings that stayed in the host must still be wired (order independence)
    expect(typeof FakeTE.prototype._styleMermaidTheme).toBe("function");
    expect(typeof FakeTE.prototype._createDiagramDrawio).toBe("function");
    // delegation must not double-apply into a throwing re-require
    expect(() => applyDiagramFamily(FakeTE)).not.toThrow();
  });

  test("G6 host ceiling: <= 800 non-empty lines and still substantial (> 400)", () => {
    const n = nonEmptyLines(read(HOST));
    expect(n).toBeLessThanOrEqual(800);
    expect(n).toBeGreaterThan(400);
  });
});
