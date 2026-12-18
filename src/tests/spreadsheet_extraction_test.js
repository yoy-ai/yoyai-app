/**
 * Spreadsheet Extraction Test
 * Run: node src/tests/spreadsheet_extraction_test.js
 */

const { test, assert, summary } = require("./helpers/micro-harness");

console.log("🧪 YOY Spreadsheet Extraction Test Suite\n");

const { normalizeAttachments } = require("../ai/asset-normalizer");
const { extractSpreadsheetAsset, parseCSVText, inferSpreadsheetMimeType } = require("../ai/spreadsheet-extractor");

test("Spreadsheet extractor infers correct MIME types", () => {
  assert(
    inferSpreadsheetMimeType("test.xlsx") === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "xlsx should be xlsx mime",
  );
  assert(inferSpreadsheetMimeType("test.xls") === "application/vnd.ms-excel", "xls should be excel mime");
  assert(inferSpreadsheetMimeType("test.csv") === "text/csv", "csv should be text/csv");
});

test("Spreadsheet extractor returns unavailable when no local path", () => {
  const result = extractSpreadsheetAsset({ assetType: "spreadsheet", name: "data.xlsx" }, {});
  assert(result.status === "unavailable", "Should be unavailable without local path");
  assert(result.reason === "local-path-missing", "Should indicate no local path");
});

test("Spreadsheet extractor returns unavailable when file not found", () => {
  const result = extractSpreadsheetAsset(
    { assetType: "spreadsheet", name: "data.xlsx", transport: { localPath: "C:/nonexistent/data.xlsx" } },
    {},
  );
  assert(result.status === "unavailable", "Should be unavailable for missing file");
});

test("CSV parser handles simple data", () => {
  const csv = "Name,Age,City\nJohn,30,Sydney\nJane,25,Melbourne";
  const result = parseCSVText(csv, { maxRows: 10 });

  assert(result.headers.length === 3, "Should have 3 headers");
  assert(result.headers[0] === "Name", "First header should be Name");
  assert(result.rows.length === 3, "Should have 3 rows (including header)");
  assert(result.truncated === false, "Should not be truncated");
});

test("CSV parser truncates large data", () => {
  const lines = [];
  for (let i = 0; i < 150; i++) {
    lines.push(`row${i},col1,col2`);
  }
  const csv = lines.join("\n");
  const result = parseCSVText(csv, { maxRows: 100 });

  assert(result.truncated === true, "Should be truncated");
  assert(result.rows.length === 100, "Should have 100 rows");
});

test("Normalizer creates spreadsheet asset with pending extraction", async () => {
  const assets = await normalizeAttachments(
    [
      {
        type: "spreadsheet",
        filename: "data.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        localPath: null,
      },
    ],
    { extractSpreadsheet: true },
  );

  assert(assets.length === 1, "Expected one asset");
  assert(assets[0].assetType === "spreadsheet", "Should be spreadsheet type");
  assert(assets[0].extraction.status === "unavailable", "Should have unavailable extraction");
});

test("Normalizer skips spreadsheet extraction when extractSpreadsheet is false", async () => {
  const assets = await normalizeAttachments(
    [
      {
        type: "spreadsheet",
        filename: "data.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        localPath: null,
      },
    ],
    { extractSpreadsheet: false },
  );

  assert(assets.length === 1, "Expected one asset");
  assert(assets[0].extraction.status === "pending", "Should still be pending");
});

summary();
