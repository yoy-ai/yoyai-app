/**
 * Text-based inline attachments (.txt/.md/.json/.xml/.log/.rtf) must be inferred as
 * "document" so selectRelevantFollowUpAssets (which keeps only pdf|document) does not
 * silently drop them on turn 2.
 *
 * Owner: src/chatroom/relay-asset-helpers.js → inferRelayAssetType()
 * Consumer: src/chatroom/relay-followup-assets.js → selectRelevantFollowUpAssets()
 *
 * Assertions are on RETURNED VALUES only — nothing depends on anything a model says.
 */
const { inferRelayAssetType, buildAssetHandleSnapshot } = require("../../chatroom/relay-asset-helpers.js");

const {
  selectRelevantFollowUpAssets,
  buildFollowUpPromptAssembly,
} = require("../../chatroom/relay-followup-assets.js");

describe("relay-asset-type: text documents are documents", () => {
  it("inferRelayAssetType({mimeType:'text/plain', name:'a.txt'}) === 'document'", () => {
    expect(inferRelayAssetType({ mimeType: "text/plain", name: "a.txt" })).toBe("document");
  });

  it("markdown/rtf mimes and .md/.json/.xml/.log/.rtf names map to 'document'", () => {
    const cases = [
      { mimeType: "text/markdown", name: "notes" },
      { mimeType: "text/rtf", name: "notes" },
      { name: "notes.md" },
      { name: "data.json" },
      { name: "feed.xml" },
      { name: "server.log" },
      { name: "notes.rtf" },
      { mimeType: "text/plain", filename: "paste.txt" },
    ];
    for (const att of cases) {
      expect(inferRelayAssetType(att)).toBe("document");
    }
  });

  it("does not reclassify image/video/audio mimes (consistent file names)", () => {
    expect(inferRelayAssetType({ mimeType: "image/png", name: "a.png" })).toBe("image");
    expect(inferRelayAssetType({ mimeType: "video/mp4", name: "a.mp4" })).toBe("video");
    expect(inferRelayAssetType({ mimeType: "audio/mpeg", name: "a.mp3" })).toBe("audio");
    expect(inferRelayAssetType({ mimeType: "application/zip", name: "a.zip" })).toBe("file");
  });

  it("chain: a .txt paste survives turn 2 (snapshot assetType + follow-up selection)", () => {
    const snapshot = buildAssetHandleSnapshot([
      { assetId: "paste_1", mimeType: "text/plain", name: "paste.txt", channel: "telegram" },
    ]);
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0].assetType).toBe("document");

    const selected = selectRelevantFollowUpAssets("summarise the attached file", snapshot);
    expect(selected.map((a) => a.assetId)).toEqual(["paste_1"]);

    const assembly = buildFollowUpPromptAssembly("summarise the attached file", snapshot);
    expect(assembly).toContain("paste.txt");
    expect(assembly).toContain("document");
  });
});
