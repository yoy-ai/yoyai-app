// [w1219 re-anchor 2026-12-19] creative-doc-family.js +8/-0L (disclaimer interpolation on docx/pptx/pdf paths) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * [win-sync w1134b] The .odt/.ods/.odp "formats" were aliases of the OOXML path: python-docx wrote the file and the
 * extension was swapped. Every strict consumer rejects that — the product was lying in the extension, not
 * supporting a format. Real ODF now, with an honest failure when odfpy is absent.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const DOC = readFileSync(path.join(ROOT, "src/tool-handlers/creative-doc-family.js"), "utf8");
const TIER1 = readFileSync(path.join(ROOT, "src/installer/tier1.js"), "utf8");

describe("the ODF writer is real and reachable", () => {
  const writer = require_(path.join(ROOT, "src/tool-handlers/creative-odf-writer.js"));

  it("exports writeOdf plus the kind map", () => {
    expect(typeof writer.writeOdf).toBe("function");
    expect(writer.ODF_KIND).toEqual({ odt: "text", ods: "spreadsheet", odp: "presentation" });
  });

  it("covers all three OpenDocument kinds", () => {
    expect(Object.keys(writer.ODF_KIND).sort()).toEqual(["odp", "ods", "odt"]);
  });

  it("the ODF branch runs BEFORE the docx branch (order is the fix)", () => {
    const odf = DOC.indexOf('if (theFmt === "odt" || theFmt === "ods" || theFmt === "odp")');
    const docx = DOC.indexOf('if (theFmt === "docx")');
    expect(odf).toBeGreaterThan(-1);
    expect(docx).toBeGreaterThan(-1);
    expect(odf).toBeLessThan(docx);
  });

  it("odt can no longer fall into the docx branch", () => {
    expect(DOC).not.toMatch(/theFmt === "docx" \|\| theFmt === "odt"/);
  });

  it("the failure is honest: names odfpy and offers the OOXML alternative", () => {
    expect(DOC).toMatch(/pip install odfpy/);
    expect(DOC).toMatch(/request docx, xlsx or pptx instead/);
  });
});

describe("odfpy is provisioned and verified", () => {
  it("is in the pip list", () => {
    const start = TIER1.indexOf("const VENV_PIP_PACKAGES");
    const block = TIER1.slice(start, TIER1.indexOf("];", start));
    expect(block).toMatch(/"odfpy"/);
  });

  it("is in the post-install verifier (installed != importable)", () => {
    // #4919 made keyImports a multi-line array; assert on the whole block, not one line.
    const start = TIER1.indexOf("const keyImports");
    const block = TIER1.slice(start, TIER1.indexOf("];", start));
    expect(block).toContain('"odf"');
  });
});

describe("doc-wide content-responsibility disclaimer stays wired", () => {
  it("docx / pptx / pdf branches interpolate the disclaimer builder", () => {
    expect(DOC).toContain('require("./doc-disclaimer").makeDocDisclaimer(this)');
    expect(DOC).toContain("${_dsc.docx}");
    expect(DOC).toContain("${_dsc.pptx}");
    expect(DOC).toContain("${_dsc.pdf}");
  });

  it("the disclaimer is built before the ODF and docx branches diverge", () => {
    const made = DOC.indexOf("makeDocDisclaimer(this)");
    const odf = DOC.indexOf('if (theFmt === "odt" || theFmt === "ods" || theFmt === "odp")');
    expect(made).toBeGreaterThan(-1);
    expect(odf).toBeGreaterThan(-1);
    expect(made).toBeLessThan(odf);
  });
});
