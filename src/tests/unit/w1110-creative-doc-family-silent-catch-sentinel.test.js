// [W1110] Pin: creative-doc-family.js 4 silent-catch sentinels — anti-regression.
// Sites (census 0553): L18 _safeStem require fallback (SILENT),
// L58 resolveDocImages degrade (SILENT), L59 IMAGE_QUERY strip (EMPTY),
// L527 xlsx/ods JSON.parse fallback (EMPTY).
// All four are INTENTIONAL swallows — comment-only sentinel fix per W1110
// playbook, zero behaviour change; fallbacks must never be deleted.
// Auditor vocab regex requires these words — keep them:
//   intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tool-handlers/creative-doc-family.js");
const SRC = readFileSync(srcPath, "utf-8");

describe("W1110 creative-doc-family silent-catch sentinels", () => {
  it("A1: _safeStem require fallback keeps sentinel vocab", () => {
    expect(SRC).toMatch(/catch \(e\) \{\s*\/\* optional module — non-fatal, keep string fallback \*\/\s*_safeStem/);
  });

  it("A2: resolveDocImages degrade comment inside catch body", () => {
    expect(SRC).toMatch(/catch \(_imgErr\) \{\s*\/\/ enrichment unavailable — best-effort strip instead/);
  });

  it("A3: IMAGE_QUERY strip inner catch keeps non-fatal sentinel", () => {
    expect(SRC).toMatch(/catch \{\s*\/\* strip failed — keep raw content, non-fatal \*\/\s*\}/);
  });

  it("A4: xlsx/ods JSON.parse fallback comment inside catch body", () => {
    expect(SRC).toMatch(/catch \{\s*\/\* not JSON — wrap as single cell, expected \*\/\s*rows = \[\[content\]\];/);
  });

  it("A5: module still loads and installs _createDocument on ToolExecutor (zero behaviour change)", async () => {
    const { applyDocFamily } = await import(srcPath);
    expect(typeof applyDocFamily).toBe("function");
    class FakeExecutor {}
    applyDocFamily(FakeExecutor);
    expect(typeof FakeExecutor.prototype._createDocument).toBe("function");
  });
});
