/**
 * assettype-ods-tsv-spreadsheet.test.js — rows 4604/4610 regression pin
 *
 * WHY: `selectRelevantFollowUpAssets()` keeps only pdf|document|spreadsheet. Any
 * attachment the canonical pipeline types as `generic_file` is therefore dropped
 * from follow-up context with no error shown to the user. The canonical classifier
 * matched only `spreadsheetml | excel | csv | .csv | .xlsx | .xls`, so `.ods`,
 * `.tsv` and `application/vnd.oasis.opendocument.spreadsheet` fell through —
 * while the unrouted relay path already handled `.ods`/`.tsv`. Two code paths
 * disagreed and the user watched "the file vanish".
 *
 * App-level on purpose: drives the SHIPPED `normalizeAttachments()` (the only
 * exported entry point) and asserts the resulting `assetType`, which is exactly
 * what `selectRelevantFollowUpAssets()` consumes. A control case proves the test
 * cannot pass by classifying everything as a spreadsheet.
 */

const path = require("node:path");
const assert = require("node:assert/strict");

const SRC_ROOT = path.resolve(__dirname, "../..");
const { normalizeAttachments } = require(path.join(SRC_ROOT, "ai/asset-normalizer.js"));

async function typeOf(att) {
  const out = await normalizeAttachments([att], { expandVisionReadyPdfToImage: false });
  return out && out[0] ? out[0].assetType : undefined;
}

describe("canonical pipeline keeps every spreadsheet shape follow-up-able", () => {
  const cases = [
    [{ name: "q3.csv", mimeType: "text/csv" }, "csv"],
    [{ name: "q3.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, "xlsx"],
    [{ name: "q3.ods" }, "ods by extension"],
    [{ name: "q3.tsv" }, "tsv by extension"],
    [{ name: "book", mimeType: "application/vnd.oasis.opendocument.spreadsheet" }, "ods by mime only"],
    [{ name: "book", mimeType: "text/tab-separated-values" }, "tsv by mime only"],
  ];

  for (const [att, label] of cases) {
    it(`types ${label} as spreadsheet (so follow-up keeps it)`, async () => {
      assert.equal(await typeOf(att), "spreadsheet");
    });
  }

  it("control: a plain text note is not a spreadsheet", async () => {
    assert.notEqual(await typeOf({ name: "notes.txt", mimeType: "text/plain" }), "spreadsheet");
  });
});
