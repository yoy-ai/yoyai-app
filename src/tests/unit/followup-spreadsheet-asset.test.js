import { describe, expect, it } from "vitest";

const {
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
  buildFollowUpAssetMemoryLine,
} = require("../../chatroom/relay-followup-assets");
const { inferRelayAssetType } = require("../../chatroom/relay-asset-helpers");

describe("spreadsheet follow-up assets", () => {
  it("infers spreadsheet for csv/xlsx in the unrouted fallback classifier", () => {
    expect(inferRelayAssetType({ name: "q3.csv" })).toBe("spreadsheet");
    expect(inferRelayAssetType({ name: "budget.XLSX" })).toBe("spreadsheet");
    expect(inferRelayAssetType({ mimeType: "text/csv" })).toBe("spreadsheet");
    expect(inferRelayAssetType({ mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })).toBe(
      "spreadsheet",
    );
  });

  it("keeps existing classifications unchanged (negative controls)", () => {
    expect(inferRelayAssetType({ name: "a.txt" })).toBe("document");
    expect(inferRelayAssetType({ name: "a.pdf" })).toBe("pdf");
    expect(inferRelayAssetType({ name: "a.png", mimeType: "image/png" })).toBe("image");
    expect(inferRelayAssetType({ name: "a.zip", mimeType: "application/zip" })).toBe("file");
    // name-only image was never inferred by name; unchanged by this fix (documents it, does not fix it)
    expect(inferRelayAssetType({ name: "a.png" })).toBe("file");
  });

  it("selects a correctly-classified spreadsheet for follow-up", () => {
    const assets = [
      { assetId: "s1", name: "q3.csv", assetType: "spreadsheet", extractedTextReady: true, routeMode: "extract" },
    ];
    expect(selectRelevantFollowUpAssets("what's in this spreadsheet?", assets)).toHaveLength(1);
  });

  it("labels the spreadsheet as a spreadsheet in the prompt assembly", () => {
    const assets = [
      { assetId: "s1", name: "q3.csv", assetType: "spreadsheet", extractedTextReady: true, routeMode: "extract" },
    ];
    const text = buildFollowUpPromptAssembly("summarise the attached spreadsheet", assets);
    expect(text).toContain("q3.csv [spreadsheet, text ready]");
  });

  it("mentions the spreadsheet in the follow-up memory line", () => {
    const assets = [{ assetId: "s1", name: "q3.csv", assetType: "spreadsheet", extractedTextReady: true }];
    expect(buildFollowUpAssetMemoryLine(assets)).toContain("q3.csv");
  });
});
