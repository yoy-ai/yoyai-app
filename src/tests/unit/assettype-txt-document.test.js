const { inferRelayAssetType } = require("../../chatroom/relay-asset-helpers");

describe("inferRelayAssetType document classification", () => {
  it("classifies text/plain .txt as document", () => {
    expect(inferRelayAssetType({ mimeType: "text/plain", name: "a.txt" })).toBe("document");
  });

  it("classifies rtf, markdown, and structured text files as document", () => {
    for (const attachment of [
      { mimeType: "application/rtf", name: "a.rtf" },
      { mimeType: "text/markdown", name: "a.md" },
      { mimeType: "application/json", name: "a.json" },
      { mimeType: "application/xml", name: "a.xml" },
      { mimeType: "text/plain", name: "a.log" },
    ]) {
      expect(inferRelayAssetType(attachment)).toBe("document");
    }
  });
});
