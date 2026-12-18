// assettype-json-xml-mime-parity.test.js
// Failing-first test for the 2026-11-24 mime-drift defect (Grace's verdict, verified by Charles):
// canonical inferAssetType() had no case for application/json or application/xml, so an attachment
// carrying one of those mimes and no matching extension normalized to "generic_file" while
// relay-asset-helpers.inferRelayAssetType() called the same attachment "document".
// selectRelevantFollowUpAssets() keeps only pdf|document => the file vanished from follow-up
// context on the canonical path with no error shown to the user.
const { normalizeAttachments } = require("../../ai/asset-normalizer");
const { inferRelayAssetType } = require("../../chatroom/relay-asset-helpers");

describe("canonical/relay asset-type parity for structured-text mimes", () => {
  it("normalizes json/xml mimes to document (same as relay), so follow-ups keep the file", async () => {
    for (const att of [
      { name: "payload", mimeType: "application/json" },
      { name: "feed", mimeType: "application/xml" },
    ]) {
      const relay = inferRelayAssetType(att);
      expect(relay).toBe("document");

      const out = await normalizeAttachments([{ ...att, sizeBytes: 10 }], {});
      expect(out[0].assetType).toBe(relay);
    }
  });

  it("keeps text/plain and application/pdf unchanged", async () => {
    const txt = await normalizeAttachments([{ name: "n", mimeType: "text/plain", sizeBytes: 10 }], {});
    expect(txt[0].assetType).toBe("document");
    const pdf = await normalizeAttachments([{ name: "n", mimeType: "application/pdf", sizeBytes: 10 }], {});
    expect(pdf[0].assetType).toBe("pdf");
  });
});
