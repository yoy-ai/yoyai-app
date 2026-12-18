/**
 * R139 — tool-defs-pdf-family.js split lineage guard (AME Cycle 590, 2026-11-03)
 * 契約: tool-defs-documents.js @ pinned 8fed0d6a8 lines 385-575 (191 行)
 *       pdf-lib require + fillPdfForm + mergePdfs + createPdf + listPdfFields
 *       byte-verbatim 搬去 runtime/sdk/tool-defs-pdf-family.js。
 * 幾何: flat CJS band cut — closureDeps=0（C583-C587 scheduler-family pattern，
 *       消費面 tool-tables-tier/tool-groups 經 tool-defs-documents 按名 re-export）。
 * Fixture-free (56c7bf65 標準): 血統來源 git history pinned SHA 8fed0d6a8。
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const HOST = path.join(REPO, "runtime/sdk/tool-defs-documents.js");
const FAM = path.join(REPO, "runtime/sdk/tool-defs-pdf-family.js");
const PIN = "8fed0d6a8"; // C589 head — pre-split last-touch commit

const B_START = 385,
  B_END = 575; // pinned numbering, 191 lines
const TOOLS = ["fillPdfForm", "mergePdfs", "createPdf", "listPdfFields"];

function pinnedLines() {
  return execSync(`git -C "${REPO}" show ${PIN}:src/runtime/sdk/tool-defs-documents.js`, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).split("\n");
}

describe("r139: tool-defs-documents PDF family split (C590)", () => {
  test("G1 lineage: family body byte-verbatim vs pinned band L385-575", () => {
    const band = pinnedLines().slice(B_START - 1, B_END);
    const fam = fs.readFileSync(FAM, "utf8").split("\n");
    const i = fam.findIndex((l) => l.startsWith("const { PDFDocument"));
    expect(i).toBeGreaterThan(0);
    expect(fam.slice(i, i + band.length)).toEqual(band);
  });

  test("G2 host zero-residue: band symbols left the main file", () => {
    const host = fs.readFileSync(HOST, "utf8");
    for (const sym of ["PDFDocument", "pdf-lib", "Filled PDF Form", "Merged PDF", "list_pdf_fields error"]) {
      expect(host).not.toContain(sym);
    }
  });

  test("G3 delegator + re-export: host requires family and exports all 4 by name", () => {
    const host = fs.readFileSync(HOST, "utf8");
    expect(host).toContain('require("./tool-defs-pdf-family")');
    for (const t of TOOLS) expect(host).toContain(t);
    expect(host.trimEnd().endsWith("};")).toBe(true); // exports tail intact
  });

  test("G4 runtime surface: require both, all 4 tools executable + schema'd", () => {
    const docs = require(HOST);
    const fam = require(FAM);
    for (const t of TOOLS) {
      expect(typeof docs[t].execute).toBe("function");
      expect(docs[t].inputSchema.jsonSchema.properties).toBeTruthy();
      expect(fam[t]).toBe(docs[t]);
    }
  });

  test("G5 anti-regrowth: host stays split (≤650L)", () => {
    const n = fs.readFileSync(HOST, "utf8").split("\n").length;
    expect(n).toBeLessThanOrEqual(650);
  });
});
