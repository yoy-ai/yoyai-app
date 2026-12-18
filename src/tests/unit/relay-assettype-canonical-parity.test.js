// relay-assettype-canonical-parity.test.js
// Value-level parity guard for the 2026-11-24 asset-type drift between the canonical
// normalizer (src/ai/asset-normalizer.js) and the relay follow-up path
// (src/chatroom/relay-asset-helpers.js).
//
// Why this exists: the two functions classify the same attachment independently. When
// they disagree, selectRelevantFollowUpAssets() (keeps only pdf|document) drops the file
// from the next turn with NO error shown to the user — a silent loss, not a crash. The
// six cases below are the shapes that actually drifted during #4597/#4602/#4605/#4613.
//
// Assertions are on RETURNED VALUES only — no stubs, no reading of source text.
const { normalizeAttachments } = require("../../ai/asset-normalizer");
const { inferRelayAssetType } = require("../../chatroom/relay-asset-helpers");

// canonical returns "generic_file" where relay falls back to "file"; that vocabulary
// difference is real but harmless ONLY because neither value is in the follow-up
// allow-list. The negative-control block below pins exactly that.
const FOLLOWUP_ALLOW_LIST = new Set(["pdf", "document"]);

async function canonicalAssetType(att) {
  const out = await normalizeAttachments([{ sizeBytes: 10, ...att }], {});
  return out[0].assetType;
}

describe("canonical/relay asset-type parity (value-level)", () => {
  // The six shapes named in the row acceptance: extension-only and mime-only, so a
  // branch that only handles one signal cannot pass by accident.
  const SIX_REQUIRED = [
    { label: "ext .html (no mime)", att: { name: "index.html" } },
    { label: "ext .htm (no mime)", att: { name: "index.htm" } },
    { label: "ext .log (no mime)", att: { name: "build.log" } },
    { label: "ext .rtf (no mime)", att: { name: "letter.rtf" } },
    { label: "mime text/rtf (no ext)", att: { name: "letter", mimeType: "text/rtf" } },
    { label: "mime application/rtf (no ext)", att: { name: "letter", mimeType: "application/rtf" } },
  ];

  it.each(SIX_REQUIRED)("$label -> document on BOTH paths", async ({ att }) => {
    const relay = inferRelayAssetType(att);
    const canonical = await canonicalAssetType(att);

    expect(relay).toBe("document");
    expect(canonical).toBe(relay);
    // if these ever diverge the file silently disappears on the next turn
    expect(FOLLOWUP_ALLOW_LIST.has(canonical)).toBe(true);
  });

  it("parity holds across the whole document family, not just the six", async () => {
    const docShapes = [
      { name: "note.txt" },
      { name: "readme.md" },
      { name: "data.json" },
      { name: "feed.xml" },
      { name: "body", mimeType: "text/plain" },
      { name: "body", mimeType: "text/markdown" },
      { name: "body", mimeType: "application/json" },
      { name: "body", mimeType: "application/xml" },
    ];
    for (const att of docShapes) {
      expect({ att, relay: inferRelayAssetType(att), canonical: await canonicalAssetType(att) }).toEqual({
        att,
        relay: "document",
        canonical: "document",
      });
    }
  });

  // NEGATIVE CONTROLS — prove the test is not vacuously green by asserting a
  // "document" result everywhere.
  it("negative control: non-document shapes classify identically and are NOT 'document'", async () => {
    const nonDoc = [
      { att: { name: "photo", mimeType: "image/png" }, expected: "image" },
      { att: { name: "scan", mimeType: "application/pdf" }, expected: "pdf" },
      { att: { name: "sheet", mimeType: "text/csv" }, expected: "spreadsheet" },
      { att: { name: "book", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, expected: "spreadsheet" },
    ];
    for (const { att, expected } of nonDoc) {
      const relay = inferRelayAssetType(att);
      const canonical = await canonicalAssetType(att);
      expect({ att, relay, canonical }).toEqual({ att, relay: expected, canonical: expected });
      expect(canonical).not.toBe("document");
    }
  });

  it("negative control: unknown mime is dropped by the follow-up allow-list on BOTH paths", async () => {
    const att = { name: "blob", mimeType: "application/zip" };
    const relay = inferRelayAssetType(att);
    const canonical = await canonicalAssetType(att);

    // vocabulary differs (relay "file" / canonical "generic_file") but the user-visible
    // outcome must agree: neither is kept in follow-up context, and neither silently
    // claims to be a document.
    expect(canonical).not.toBe("document");
    expect(relay).not.toBe("document");
    expect(FOLLOWUP_ALLOW_LIST.has(canonical)).toBe(false);
    expect(FOLLOWUP_ALLOW_LIST.has(relay)).toBe(false);
  });

  it("negative control: an extension alone cannot smuggle a binary into the document branch", async () => {
    // image with a document-ish name must stay image on both paths
    const att = { name: "report.txt", mimeType: "image/png" };
    expect(inferRelayAssetType(att)).toBe("image");
    expect(await canonicalAssetType(att)).toBe("image");
  });
});
