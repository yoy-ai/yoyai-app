/**
 * OPS/pr-lineage: relay-spreadsheet-followup-select
 *
 * A user attaches a .csv/.xlsx and asks a follow-up about it. The asset must be
 * classified as "spreadsheet" AND survive the follow-up allow-list, otherwise the
 * file is silently dropped and the user gets a generic answer with no error.
 *
 * Owner:    src/chatroom/relay-asset-helpers.js  → inferRelayAssetType()
 * Consumer: src/chatroom/relay-followup-assets.js → selectRelevantFollowUpAssets()
 *
 * Every assertion is on a RETURNED VALUE. Nothing here depends on what a model says.
 * Chain read-back: buildAssetHandleSnapshot() → selectRelevantFollowUpAssets().
 */
const { inferRelayAssetType, buildAssetHandleSnapshot } = require("../../chatroom/relay-asset-helpers.js");

const { selectRelevantFollowUpAssets } = require("../../chatroom/relay-followup-assets.js");

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

describe("assettype: csv/xlsx classify as spreadsheet", () => {
  it("inferRelayAssetType({name:'q.csv', mime:'text/csv'}) === 'spreadsheet'", () => {
    expect(inferRelayAssetType({ name: "q.csv", mime: "text/csv" })).toBe("spreadsheet");
  });

  it("inferRelayAssetType({name:'q.xlsx', mimeType: XLSX_MIME}) === 'spreadsheet'", () => {
    expect(inferRelayAssetType({ name: "q.xlsx", mimeType: XLSX_MIME })).toBe("spreadsheet");
  });

  it("never falls back to 'file', even when only .mime is supplied (NO mimeType)", () => {
    // The row's explicit acceptance: an object carrying only `mime` must still classify.
    // Pre-fix this returned "file" because only att.mimeType was read.
    expect(inferRelayAssetType({ name: "payload", mime: "text/csv" })).toBe("spreadsheet");
    expect(inferRelayAssetType({ name: "payload", mime: XLSX_MIME })).toBe("spreadsheet");
    expect(inferRelayAssetType({ name: "payload", mime: "text/csv" })).not.toBe("file");
  });
});

describe("assettype: follow-up selection keeps the spreadsheet", () => {
  it("q3.csv survives the chain (snapshot -> select) with length 1", () => {
    const snapshot = buildAssetHandleSnapshot([{ name: "q3.csv", mimeType: "text/csv" }]);
    const selected = selectRelevantFollowUpAssets("summarise the table in q3.csv", snapshot);
    expect(selected).toHaveLength(1);
    expect(selected[0].name).toBe("q3.csv");
    expect(selected[0].assetType).toBe("spreadsheet");
  });

  it("book.xlsx survives the chain with length 1", () => {
    const snapshot = buildAssetHandleSnapshot([{ name: "book.xlsx", mimeType: XLSX_MIME }]);
    const selected = selectRelevantFollowUpAssets("summarise the table in book.xlsx", snapshot);
    expect(selected).toHaveLength(1);
    expect(selected[0].assetType).toBe("spreadsheet");
  });

  it("a .zip is still NOT selected", () => {
    const snapshot = buildAssetHandleSnapshot([{ name: "bundle.zip", mimeType: "application/zip" }]);
    expect(selectRelevantFollowUpAssets("summarise the table in bundle.zip", snapshot)).toHaveLength(0);
  });
});

describe("assettype: negative control — no reclassification", () => {
  it("pdf and docx keep their types", () => {
    expect(inferRelayAssetType({ name: "a.pdf" })).toBe("pdf");
    expect(
      inferRelayAssetType({
        name: "memo.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    ).toBe("document");
  });

  it("png / pdf / zip are NOT reclassified as spreadsheet", () => {
    // Note: on main, {name:'photo.png'} with no mime infers "file" (inferRelayAssetType
    // has no image-extension fallback — pre-existing, out of this row's scope). The pin
    // here is only that this change does not reclassify them.
    expect(inferRelayAssetType({ name: "photo.png" })).not.toBe("spreadsheet");
    expect(inferRelayAssetType({ name: "a.pdf" })).not.toBe("spreadsheet");
    expect(inferRelayAssetType({ name: "bundle.zip" })).not.toBe("spreadsheet");
    expect(inferRelayAssetType({ name: "photo.png", mimeType: "image/png" })).toBe("image");
  });
});
