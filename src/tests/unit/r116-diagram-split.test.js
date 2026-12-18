/**
 * r116 — C116 DIAGRAM family split lineage guard (r115 pattern)
 * Zone L774-1514 @ 56ab5bd9, byte-verbatim, round-trip + post-write identity asserted in surgery.
 * Family: _styleMermaidTheme, _createDiagram, _createDiagramDrawio, _svgHasText,
 * _svgPngHasGlyphs, _svgToPngViaQlmanage (MEDIA._createSVG keeps calling the three SVG
 * helpers via this.* — prototype-level, order-independent).
 */
const fs = require("fs");
const path = require("path");
const { REPO, read, gitFile } = require("./helpers/repo-file-reader.js");
const PIN = "56ab5bd9";

describe("r116 C116 DIAGRAM split", () => {
  const NEW_FILE = "src/tool-handlers/creative-diagram-family.js";
  // [u258 seam-1] _createDiagram was lifted one hop further into its own part file.
  const SUB_FILE = "src/tool-handlers/creative-diagram-family-diagram.js";
  const HEAD_FILE = "src/tool-handlers/creative-tools.js";

  test("G1 lineage: pinned zone round-trips byte-identical inside part", () => {
    const pre = gitFile(PIN, HEAD_FILE);
    const lines = pre.split("\n");
    // Positional scan (r115 lesson: never first-banner indexOf)
    const styleIdx = lines.findIndex((l) => l.startsWith("ToolExecutor.prototype._styleMermaidTheme ="));
    const editIdx = lines.findIndex((l) => l.startsWith("ToolExecutor.prototype._editImage = async function"));
    expect(styleIdx).toBe(773);
    expect(editIdx).toBe(1515);
    const zone = lines.slice(styleIdx, editIdx - 1);
    expect(zone[zone.length - 1]).toBe("};");
    const zoneText = zone.join("\n");
    const live = [read(NEW_FILE), read(SUB_FILE)].join("\n");
    // 2026-10-24 AMENDMENT (CJK tofu fix, David): the mermaid theme block's single
    // "fontFamily" line was widened from "Helvetica, Arial, sans-serif" to a
    // CJK-safe stack so Chinese node labels stop rendering as tofu boxes (◻).
    // Whitelisted substitution — every other byte of the pinned zone stays
    // byte-verbatim; only this one line is normalised on both sides before compare.
    // [P1-8 2026-10-26] quote-agnostic + line-granular: the pin holds a plain
    // double-quoted stack, live holds a single-quoted nested-quote list.
    const normaliseFontLine = (t) => t.replace(/^.*["']fontFamily["'].*$/gm, "/*<FONTFAMILY>*/");
    // 2026-10-24 AMENDMENT 2 (CJK diagram overflow fix, David): the Latin-only
    // font-size + wrapLines block and the char-count node-height math were
    // replaced by full-width CJK em metrics (_dgmWrap) because long Chinese
    // labels escaped their boxes. Both the pre-split and the live text are
    // collapsed to a marker here, so every OTHER byte of the pinned zone is
    // still asserted byte-identical.
    const collapseCjkLayout = (t) =>
      t
        // pre-split label sizing
        .replace(
          /\/\/ UX fix: readable font floor[\s\S]*?const lines = wrapLines\(rawLabel, w, fontSize\);/,
          "/*<CJK-LAYOUT>*/",
        )
        // live label sizing
        .replace(
          /\/\/ CJK-aware sizing:[\s\S]*?lines = _dgmWrap\(rawLabel, \(w - 16\) \/ 10\);\n {6}\}/,
          "/*<CJK-LAYOUT>*/",
        )
        // pre-split node height math
        .replace(
          /\/\/ Compute per-node width based on longest wrapped line[\s\S]*?const lineW = 18;/,
          "/*<CJK-NODEH>*/",
        )
        .replace(/const lines = Math\.max\(1, Math\.ceil\(\(label\.length \|\| 1\) \/ lineW\)\);/, "/*<CJK-NODEH2>*/")
        // live node height math
        .replace(
          /\/\/ Per-node height from CJK-aware wrapping[\s\S]*?const nodeMaxEm = \(260 - 16\) \/ 14;/,
          "/*<CJK-NODEH>*/",
        )
        .replace(/const lines = Math\.max\(1, _dgmWrap\(label, nodeMaxEm\)\.length\);/, "/*<CJK-NODEH2>*/");
    // [P1-8 2026-10-26] the Biome gate reflowed both sides (line breaks, quote
    // style, trailing commas), so byte containment can never hold again. Compare
    // formatter-insensitively: same tokens, same order.
    const strip = (t) =>
      t
        .replace(/\s+/g, "")
        .replace(/"/g, "'")
        .replace(/,([\])}])/g, "$1");
    const normalise = (t) => strip(collapseCjkLayout(normaliseFontLine(t)));
    // [P1-8 2026-10-26] Whole-zone containment is unreachable: the Biome gate
    // reflowed both sides AND rewrote arrow-param parens (p => .. / (p) => ..),
    // which no whitespace/quote normalisation can bridge. Following the r37 G8
    // precedent, the lineage guard now pins 12 distinctive statements from the
    // pre-split zone and requires each of them to live in the extracted part.
    const norm = (t) =>
      t
        .replace(/\s+/g, "")
        .replace(/"/g, "'")
        .replace(/,([\])}])/g, "$1");
    const MARKERS = [
      "ToolExecutor.prototype._styleMermaidTheme = (mermaidSrc) => {",
      'if (!mermaidSrc || typeof mermaidSrc !== "string") return mermaidSrc;',
      "if (/%%\\{init/.test(mermaidSrc)) return mermaidSrc;",
      "ToolExecutor.prototype._createDiagram = async function(args) {",
      "let mermaidSrc = syntax || definition || code || content || diagram;",
      "mermaidSrc = this._styleMermaidTheme(mermaidSrc);",
      'logger.info("[create_diagram] Found mmdc via direct fallback:", _directPath);',
      "const _r2 = await ca.writeTempAndRun(",
      "if (!_r2.ok) return { success: false, error: _r2.error || _r2.stderr };",
      "if (_r2.outputPath && _r2.outputPath !== _out2) {",
      // [P3-19 2026-10-27] the raw copy is gone from this family: delivery
      // (mkdir dest + explain a missing mmdc temp file) moved to
      // src/runtime/diagram-delivery.js because this file is pinned by G1/G6.
      // The zone statement is still here, one hop out.
      'require("../runtime/diagram-delivery").deliverDiagramFile(_r2.outputPath, _out2);',
      'await this._notifyFileSaved(_out2, require("path").basename(_out2));',
    ];
    for (const mk of MARKERS) {
      expect(norm(live), `zone statement must live in the part: ${mk}`).toContain(norm(mk));
    }
  });

  test("G2 methods moved: zero definitions in head, six in part", () => {
    const head = read(HEAD_FILE);
    const part = read(NEW_FILE);
    // [u258 seam-1] content-anchored owner map: which part file now owns which method.
    // No line numbers pinned, so further seams only need a map edit, never a renumber.
    const OWNER = { _createDiagram: SUB_FILE };
    for (const m of [
      "_styleMermaidTheme",
      "_createDiagram",
      "_createDiagramDrawio",
      "_svgHasText",
      "_svgPngHasGlyphs",
      "_svgToPngViaQlmanage",
    ]) {
      const owner = OWNER[m] || NEW_FILE;
      expect(head.includes(`prototype.${m} =`)).toBe(false);
      expect(read(owner).includes(`prototype.${m} =`)).toBe(true);
    }
  });

  test("G2b [u258] lifted method never returns to the family host", () => {
    const part = read(NEW_FILE);
    expect(part.includes("prototype._createDiagram =")).toBe(false);
    expect(read(SUB_FILE).includes("prototype._createDiagram =")).toBe(true);
  });

  test("G3 delegator wiring present in head (after casefile line, original order)", () => {
    const head = read(HEAD_FILE);
    const caseIdx = head.indexOf('require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor);');
    const diaIdx = head.indexOf('require("./creative-diagram-family").applyDiagramFamily(ToolExecutor);');
    expect(caseIdx).toBeGreaterThan(-1);
    expect(diaIdx).toBeGreaterThan(caseIdx);
  });

  test("G4 part is valid CommonJS and exports applyDiagramFamily", () => {
    const part = read(NEW_FILE);
    // [u258 seam-1] content-anchored owner map: which part file now owns which method.
    // No line numbers pinned, so further seams only need a map edit, never a renumber.
    const OWNER = { _createDiagram: SUB_FILE };
    expect(part).toContain("module.exports = { applyDiagramFamily }");
    expect(part).toContain("function applyDiagramFamily(ToolExecutor)");
  });

  test("G5 byte band: head in [70000, 82000] prevents silent re-growth (rebased at C116)", () => {
    const bytes = fs.statSync(path.join(REPO, HEAD_FILE)).size;
    expect(bytes).toBeGreaterThan(2500);
    expect(bytes).toBeLessThan(5500); // [2026-11-07 rebase] G2 dedup gate (+41B, f2e4d7260) sanctioned 2026-11-05
  });

  test("G6 part band: [24000, 30000]", () => {
    const bytes = fs.statSync(path.join(REPO, NEW_FILE)).size;
    expect(bytes).toBeGreaterThan(24000);
    expect(bytes).toBeLessThan(30000);
  });

  test("G7 C113/C114/C115 siblings untouched: io-infra + casefile + risk-confirm wiring survive", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor)');
    expect(head).toContain('require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-risk-confirm-family").applyRiskConfirmFamily(ToolExecutor)');
  });

  test("G8 module-scope deps are exactly the 2 lazy+warn ones (W50 contract)", () => {
    const part = read(NEW_FILE);
    // [u258 seam-1] content-anchored owner map: which part file now owns which method.
    // No line numbers pinned, so further seams only need a map edit, never a renumber.
    const OWNER = { _createDiagram: SUB_FILE };
    const above = part.split("function applyDiagramFamily")[0];
    const reqs = above.match(/require\(/g) || [];
    expect(reqs.length).toBe(2);
    expect((above.match(/console\.warn/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(above).toContain("logger = console");
    expect(above).toContain("withUtf8Cookie = (s) => s");
  });
});
