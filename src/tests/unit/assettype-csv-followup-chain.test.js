const { inferRelayAssetType, buildAssetHandleSnapshot } = require("../../chatroom/relay-asset-helpers.js");
const {
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
} = require("../../chatroom/relay-followup-assets.js");

// ROW ops/pr-lineage:relay-spreadsheet-followup-chain (2026-11-24)
// Full-chain proof: a real .csv attachment must survive
// inferRelayAssetType -> buildAssetHandleSnapshot -> selectRelevantFollowUpAssets
// -> buildFollowUpPromptAssembly. #4604's own test hand-built asset objects
// with assetType:"spreadsheet" pre-set, so it never proved the REAL snapshot
// builder output flows through the allowlist. This test closes that gap.

describe("assettype: csv/xlsx survives attachment->snapshot->select->assembly", () => {
  test("inferRelayAssetType classifies csv/xlsx as spreadsheet (not fallback 'file')", () => {
    expect(inferRelayAssetType({ name: "q.csv", mimeType: "text/csv" })).toBe("spreadsheet");
    expect(
      inferRelayAssetType({
        name: "q.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    ).toBe("spreadsheet");
  });

  test("real buildAssetHandleSnapshot carries spreadsheet type for the csv attachment", () => {
    const assets = buildAssetHandleSnapshot([{ assetId: "att_csv_1", name: "q3.csv", mimeType: "text/csv" }]);
    const csv = assets.find((a) => a.assetId === "att_csv_1");
    expect(csv).toBeDefined();
    expect(csv.assetType).toBe("spreadsheet");
  });

  test("csv survives selectRelevantFollowUpAssets (length 1)", () => {
    const assets = buildAssetHandleSnapshot([{ assetId: "att_csv_1", name: "q3.csv", mimeType: "text/csv" }]);
    const selected = selectRelevantFollowUpAssets("summarise the table in q3.csv", assets);
    expect(selected).toHaveLength(1);
    expect(selected[0].name).toBe("q3.csv");
  });

  test("csv survives into buildFollowUpPromptAssembly output text", () => {
    const assets = buildAssetHandleSnapshot([{ assetId: "att_csv_1", name: "q3.csv", mimeType: "text/csv" }]);
    const text = buildFollowUpPromptAssembly("summarise the table in q3.csv", assets);
    expect(text).not.toBe("");
    expect(text).toContain("q3.csv");
    expect(text).toContain("spreadsheet");
  });

  test("negative control: .zip attachment is never selected", () => {
    const assets = buildAssetHandleSnapshot([
      { assetId: "att_zip_1", name: "archive.zip", mimeType: "application/zip" },
    ]);
    expect(selectRelevantFollowUpAssets("summarise the table in archive.zip", assets)).toHaveLength(0);
  });
});
