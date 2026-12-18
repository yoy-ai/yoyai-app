/**
 * P0 Attachment Extraction Regression Tests
 * Boss directive 2026-09-18: ensure DOCX/PDF/XLSX all extract properly and
 * every extractor call-site is await-guarded. Catches the class of bug where
 * async extraction returned a Promise (status === undefined) silently.
 *
 * Run: node src/tests/p0_extraction_regression_test.js
 * Exit 0 = all pass.
 */
const fs = require("fs");
const path = require("path");
const { normalizeAttachments } = require("../ai/asset-normalizer");
const { executeRoutingActions } = require("../ai/routing-actions");
const { test, assert, summary } = require("./helpers/micro-harness");
const { makeTempDocx, makeTempPdf, makeTempXlsx, makeTempCsv } = require("./helpers/doc-fixture");
const { rmTmpDir } = require("./helpers/tmp-dir");

/* ---------- Helpers ---------- */

const KNOWN_STATUSES = new Set([
  "ready",
  "empty",
  "error",
  "unavailable",
  "unsupported",
  "skipped",
  "pending",
  "transcribed",
]);

function assertValidStatus(status, label) {
  assert(
    typeof status === "string" && status.length > 0,
    `${label}: status must be a non-empty string, got ${JSON.stringify(status)}`,
  );
  assert(
    KNOWN_STATUSES.has(status),
    `${label}: status "${status}" is not in the unified contract (${[...KNOWN_STATUSES].join(",")})`,
  );
}

/* ---------- P0-1/2: await regression (video + spreadsheet call-sites) ---------- */

test("P0: video extractor call-sites are await-guarded in asset-normalizer", async () => {
  const src = fs.readFileSync(path.join(__dirname, "../ai/asset-normalizer.js"), "utf8");
  assert(
    /const\s+videoExtraction\s*=\s*await\s+extractVideoAsset/.test(src),
    "asset-normalizer video extraction must be awaited (status would be undefined otherwise)",
  );
  assert(
    /const\s+spreadsheetExtraction\s*=\s*await\s+extractSpreadsheetAsset/.test(src),
    "asset-normalizer spreadsheet extraction must be awaited",
  );
});

test("P0: all four extractor call-sites are await-guarded in routing-actions", async () => {
  const src = fs.readFileSync(path.join(__dirname, "../ai/routing-actions.js"), "utf8");
  for (const fn of ["extractDocumentAsset", "extractAudioAsset", "extractVideoAsset", "extractSpreadsheetAsset"]) {
    assert(new RegExp(`=\\s*await\\s+${fn}\\(`).test(src), `routing-actions ${fn} call must be awaited`);
  }
});

/* ---------- P0-3: DOCX / PDF / XLSX live regression ---------- */

test("DOCX extraction: status ready + real paragraph text survives normalizeAttachments", async () => {
  const temp = makeTempDocx(["Invoice total HK$101,220", "Payee Engine Far East Limited"]);
  const assets = await normalizeAttachments([
    {
      type: "docx",
      filename: "letterhead.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      localPath: temp.file,
    },
  ]);
  assert(assets.length === 1, "expected 1 asset");
  const ex = assets[0].extraction || {};
  assertValidStatus(ex.status, "DOCX");
  assert(ex.status === "ready", `DOCX expected ready, got ${ex.status}`);
  assert(/Invoice total/.test(ex.text || ""), "DOCX text missing paragraph 1");
  assert(/Engine Far East/.test(ex.text || ""), "DOCX text missing paragraph 2");
  rmTmpDir(temp.dir);
});

test("PDF extraction: status ready + stream text extracted", async () => {
  const temp = makeTempPdf("Quarterly revenue grew 18 percent");
  const assets = await normalizeAttachments([
    { type: "pdf", filename: "report.pdf", mimeType: "application/pdf", localPath: temp.file, sizeBytes: 2048 },
  ]);
  assert(assets.length === 1, "expected 1 asset");
  const ex = assets[0].extraction || {};
  assertValidStatus(ex.status, "PDF");
  assert(ex.status === "ready", `PDF expected ready, got ${ex.status}`);
  assert(/Quarterly revenue/.test(ex.text || ""), "PDF text missing stream content");
  rmTmpDir(temp.dir);
});

test("XLSX extraction: normalizeAttachments returns non-undefined status", async () => {
  const temp = makeTempXlsx([
    ["Item", "Amount"],
    ["Project development consultant", "101220"],
  ]);
  const assets = await normalizeAttachments([
    {
      type: "xlsx",
      filename: "invoice.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      localPath: temp.file,
    },
  ]);
  assert(assets.length === 1, "expected 1 asset");
  const ex = assets[0].extraction || {};
  // The critical regression: status used to be undefined when extraction was not awaited
  assert(ex.status !== undefined, "XLSX extraction.status must never be undefined (missing await regression)");
  assertValidStatus(ex.status, "XLSX");
  rmTmpDir(temp.dir);
});

test("CSV extraction: normalizeAttachments returns ready + row content", async () => {
  const temp = makeTempCsv([
    ["client", "phone"],
    ["James Wong", "68552599"],
  ]);
  const assets = await normalizeAttachments([
    { type: "csv", filename: "contacts.csv", mimeType: "text/csv", localPath: temp.file },
  ]);
  const ex = (assets[0] && assets[0].extraction) || {};
  assert(ex.status !== undefined, "CSV extraction.status must never be undefined");
  assertValidStatus(ex.status, "CSV");
  assert(/James Wong/.test(ex.text || ""), "CSV text missing row content");
  rmTmpDir(temp.dir);
});

/* ---------- P0-4: unified status contract across all four extractors ---------- */

test("status contract: routing-actions results always carry a valid status", async () => {
  const tempX = makeTempXlsx([["a", "b"]]);
  const tempD = makeTempDocx(["hello"]);
  const asset = {
    assetType: "spreadsheet",
    filename: "sheet.xlsx",
    localPath: tempX.file,
  };
  const results = await executeRoutingActions(asset, ["extract-spreadsheet-data"], {});
  assert(results.spreadsheet, "expected spreadsheet result");
  assertValidStatus(results.spreadsheet.status, "routing spreadsheet");

  const asset2 = { assetType: "document", filename: "doc.docx", localPath: tempD.file };
  const results2 = await executeRoutingActions(asset2, ["extract-document-text-before-send"], {});
  assert(results2.document, "expected document result");
  assertValidStatus(results2.document.status, "routing document");
  rmTmpDir(tempX.dir);
  rmTmpDir(tempD.dir);
});

test("status contract: unknown/unsupported actions never return undefined status", async () => {
  const results = await executeRoutingActions(
    { assetType: "image", filename: "x.png" },
    ["extract-image-description-before-send", "totally-unknown-action"],
    {},
  );
  assertValidStatus(results.image && results.image.status, "image action");
  assert(results["totally-unknown-action"], "unknown action must still return an entry");
  assert(results["totally-unknown-action"].status === "skipped", "unknown action expected skipped");
});

summary();
