/**
 * [#925 F12] document-extractor — no dead destructured binding for summariseSpreadsheetData
 *
 * Issue #925 finding #12: `src/ai/document-extractor.js:305` destructured
 * `summariseSpreadsheetData` from `./spreadsheet-extractor`, but that module
 * never exported it (it is an internal helper, defined at L200 but absent
 * from `module.exports`). The binding was never used — pure drift noise —
 * but it is exactly the shape the AST audit flags, and it silently lies
 * about the target module's public surface.
 *
 * Fix: destructure only `extractSpreadsheetAsset` (the only member used).
 *
 * This test pins three things:
 *   1. document-extractor.js no longer references the dead name
 *   2. spreadsheet-extractor.js keeps the helper internal (not exported)
 *   3. the runtime require of document-extractor resolves and exposes its
 *      real public surface (extractDocumentAsset et al.) — no regression
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docPath = path.resolve(__dirname, "../../ai/document-extractor.js");
const sheetPath = path.resolve(__dirname, "../../ai/spreadsheet-extractor.js");

describe("#925 F12 — document-extractor dead destructured binding removed", () => {
  it("document-extractor.js no longer destructures summariseSpreadsheetData", () => {
    const src = readFileSync(docPath, "utf8");
    expect(src).not.toMatch(
      /const\s*\{[^}]*summariseSpreadsheetData[^}]*\}\s*=\s*require\("\.\/spreadsheet-extractor"\)/,
    );
  });

  it("spreadsheet-extractor.js still does NOT export summariseSpreadsheetData (internal helper stays internal)", () => {
    const mod = require("../../ai/spreadsheet-extractor.js");
    expect(mod.summariseSpreadsheetData).toBeUndefined();
    // the members it DOES export remain intact
    expect(typeof mod.extractSpreadsheetAsset).toBe("function");
  });

  it("document-extractor loads at runtime and keeps its public surface", () => {
    const mod = require("../../ai/document-extractor.js");
    expect(typeof mod.extractDocumentAsset).toBe("function");
    expect(typeof mod.extractPdfTextFromBuffer).toBe("function");
    expect(typeof mod.extractDocxTextFromBuffer).toBe("function");
  });
});
