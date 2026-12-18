/**
 * A6 files:followup-assets-flat-transport — APP-LEVEL acceptance.
 *
 * Three independent root causes, proved through real product functions only
 * (no stubs of the code under test):
 *   R3 intent gate — detectDocumentFollowUpIntent must recognise the phrasing a
 *      user actually types ("Quote the passphrase from the attached file exactly").
 *   R2 flat transport — AttachmentRegistry.list() returns FLAT records
 *      (record.localPath), but the follow-up consumers read asset.transport?.localPath,
 *      so real registry output degrades to "path unavailable" / rehydrate 0.
 *   R1 inline data — a .json asset carrying a base64 data URL but whose temp
 *      localPath has been swept is reported "unavailable"/len 0, so the text never
 *      reaches the prompt (only a dead read_file path does).
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
// vitest globals (describe/it/expect/afterAll) are enabled in vitest.config.js

const { normalizeAttachments } = require("../../ai/asset-normalizer.js");
const { buildRelayUserContent } = require("../../chatroom/relay-user-content.js");
const { AttachmentRegistry } = require("../../chatroom/attachment-registry.js");
const {
  detectDocumentFollowUpIntent,
  buildAttachmentGroundingDirective,
  buildRehydratedAttachmentsForFollowUp,
} = require("../../chatroom/relay-followup-assets.js");

const PAYLOAD = '{"project":"HarbourLine","passphrase":"HARBOUR-5521","tier":"gold"}';
const ASK = "Quote the passphrase from the attached file exactly. One line only.";

const cleanupDirs = [];
afterAll(() => {
  for (const dir of cleanupDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  }
});

function inlineDataJsonAttachment() {
  // LIVE APP SHAPE (topic history, turn where the file was attached): the record
  // carries the full base64 payload in `url` AND a localPath pointing at a tmp
  // file that has already been swept. Materialisation is skipped (localPath is
  // set), so extraction has nothing to read even though the bytes are in memory.
  const deadPath = path.join(os.tmpdir(), "a4-probe-ce9c1989.json");
  try {
    fs.rmSync(deadPath, { force: true });
  } catch (_) {
    /* best effort */
  }
  return {
    type: "file",
    name: "a4-probe-ce9c1989.json",
    filename: "a4-probe-ce9c1989.json",
    mimeType: "application/json",
    localPath: deadPath,
    size: PAYLOAD.length,
    sizeBytes: PAYLOAD.length,
    url: "data:application/json;base64," + Buffer.from(PAYLOAD, "utf8").toString("base64"),
  };
}

describe("R1 inline-data fallback (attach -> prompt assembly)", () => {
  it("uses the base64 payload when localPath is absent, and the prompt carries the file text", async () => {
    const attachment = inlineDataJsonAttachment();

    const normalized = await normalizeAttachments([attachment]);
    const asset = normalized[0];

    expect(asset.assetType).toBe("document");
    // RED today: status "unavailable", reason "local-path-missing", text null
    expect(asset.extraction.status).toBe("ready");
    expect(String(asset.extraction.text || "")).toContain("HARBOUR-5521");

    const routePlan = {
      assetRoutes: [{ assetId: asset.id, assetType: "document", mode: "extract" }],
      normalizedAssets: normalized,
    };

    const built = await buildRelayUserContent({
      userText: ASK,
      attachments: [attachment],
      routePlan,
      preflight: null,
      supportsVision: false,
      recentAssetHandles: [],
    });

    const promptText = typeof built.userContent === "string" ? built.userContent : JSON.stringify(built.userContent);
    // RED today: prompt only carries the marker + a read_file() of a path that does not exist
    expect(promptText).toContain("HARBOUR-5521");
  });
});

describe("R2 flat registry records (real AttachmentRegistry.list() output)", () => {
  it("grounding directive exposes the real path and rehydration is non-empty", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a6-flat-records-"));
    cleanupDirs.push(dir);
    const realPath = path.join(dir, "config-a4.json");
    fs.writeFileSync(realPath, PAYLOAD, "utf8");

    const attachment = {
      type: "file",
      name: "config-a4.json",
      filename: "config-a4.json",
      mimeType: "application/json",
      localPath: realPath,
      size: PAYLOAD.length,
      sizeBytes: PAYLOAD.length,
    };

    const normalized = await normalizeAttachments([attachment]);
    expect(normalized[0].extraction.status).toBe("ready");

    const registry = new AttachmentRegistry();
    registry.registerTurn(normalized, {
      assetRoutes: [{ assetId: normalized[0].id, assetType: "document", mode: "extract" }],
    });

    const records = registry.list();
    expect(records.length).toBe(1);
    // Real registry shape: FLAT localPath, no transport sub-object.
    expect(records[0].localPath).toBe(realPath);
    expect(records[0].transport).toBeUndefined();

    const directive = buildAttachmentGroundingDirective(records);
    // RED today: "path unavailable - ask user to confirm the file location"
    expect(directive).toContain("read_file(" + JSON.stringify(realPath) + ")");

    const rehydrated = buildRehydratedAttachmentsForFollowUp(ASK, records);
    // RED today: 0 (both intent gate and the transport-only read drop it)
    expect(rehydrated.length).toBeGreaterThan(0);
    expect(rehydrated[0].localPath).toBe(realPath);
  });
});

describe("R3 intent gate (real user phrasing)", () => {
  it("recognises 'Quote the passphrase from the attached file exactly'", () => {
    // RED today: false — no pattern matches "the attached file" / "quote"
    expect(detectDocumentFollowUpIntent(ASK)).toBe(true);
  });

  it("recognises 'what was the passphrase in the attached file?'", () => {
    expect(detectDocumentFollowUpIntent("what was the passphrase in the attached file?")).toBe(true);
  });

  it("still ignores unrelated chatter", () => {
    expect(detectDocumentFollowUpIntent("what is the weather in Sydney tomorrow")).toBe(false);
  });
});

describe("R4 the value read on turn 1 survives into turn 2 (attach -> rehydrate -> prompt)", () => {
  it("reads the same passphrase back through the follow-up prompt", async () => {
    const attachment = inlineDataJsonAttachment();

    // ---- turn 1: attach + normalize + register
    const normalized = await normalizeAttachments([attachment]);
    expect(normalized[0].extraction.status).toBe("ready");
    expect(String(normalized[0].extraction.text || "")).toContain("HARBOUR-5521");

    const registry = new AttachmentRegistry();
    registry.registerTurn(normalized, {
      assetRoutes: [{ assetId: normalized[0].id, assetType: "document", mode: "extract" }],
    });
    const records = registry.list();
    expect(records.length).toBe(1);

    // ---- turn 2: the user asks again, the asset must be rehydrated
    const rehydrated = buildRehydratedAttachmentsForFollowUp(ASK, records);
    expect(rehydrated.length).toBeGreaterThan(0);

    const again = await normalizeAttachments(rehydrated);
    // RED today: the registry record keeps only path-ish fields, so the bytes are
    // gone and the second turn degrades to unavailable / len 0.
    console.log("[R4] turn-1 extraction =", JSON.stringify(normalized[0].extraction).slice(0, 160));
    console.log("[R4] registry record keys =", JSON.stringify(Object.keys(records[0])));
    console.log("[R4] rehydrated[0] keys =", JSON.stringify(Object.keys(rehydrated[0] || {})));
    console.log("[R4] turn-2 extraction =", JSON.stringify(again[0] && again[0].extraction).slice(0, 160));
    expect(again[0].extraction.status).toBe("ready");
    expect(String(again[0].extraction.text || "")).toContain("HARBOUR-5521");

    // ---- and it must actually reach the second prompt
    const built = await buildRelayUserContent({
      userText: ASK,
      attachments: rehydrated,
      routePlan: {
        assetRoutes: [{ assetId: again[0].id, assetType: "document", mode: "extract" }],
        normalizedAssets: again,
      },
      preflight: null,
      supportsVision: false,
      recentAssetHandles: [],
    });
    const promptText = typeof built.userContent === "string" ? built.userContent : JSON.stringify(built.userContent);
    console.log("[R4] turn-2 prompt head =", JSON.stringify(promptText.slice(0, 240)));
    expect(promptText).toContain("HARBOUR-5521");
  });
});
