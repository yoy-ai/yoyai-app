import { describe, expect, it } from "vitest";

const { normalizeAttachments } = require("../../ai/asset-normalizer");
const { executeRoutingActions } = require("../../ai/routing-actions");
const { buildEngineUserMessageParts } = require("../../ai/engine");

describe("Unified attachment pipeline regressions", () => {
  it("awaits extraction and preserves status for DOCX, PDF, XLSX, image, audio and video", async () => {
    const assets = await normalizeAttachments([
      { name: "brief.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      { name: "scan.pdf", mimeType: "application/pdf" },
      { name: "numbers.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      { name: "photo.png", mimeType: "image/png", dataUri: "data:image/png;base64,AA==" },
      { name: "meeting.mp3", mimeType: "audio/mpeg" },
      { name: "clip.mp4", mimeType: "video/mp4" },
    ]);

    expect(assets).toHaveLength(6);
    for (const asset of assets) {
      expect(asset.extraction).toBeDefined();
      expect(asset.extraction).not.toBeInstanceOf(Promise);
      expect(typeof asset.extraction.status).toBe("string");
    }
    expect(assets.map((asset) => asset.assetType)).toEqual([
      "document",
      "pdf",
      "spreadsheet",
      "image",
      "audio",
      "video",
    ]);
  });

  it("awaits async routing extractors and returns plain result objects", async () => {
    const documentResult = await executeRoutingActions(
      { assetType: "pdf", name: "scan.pdf", transport: { localPath: null } },
      ["extract-pdf-text-before-send"],
    );
    const audioResult = await executeRoutingActions(
      { assetType: "audio", name: "meeting.mp3", transport: { localPath: null } },
      ["extract-audio-transcript"],
    );

    expect(documentResult.document).toBeDefined();
    expect(audioResult.audio).toBeDefined();
    expect(documentResult.document).not.toBeInstanceOf(Promise);
    expect(audioResult.audio).not.toBeInstanceOf(Promise);
    expect(typeof documentResult.document.status).toBe("string");
    expect(typeof audioResult.audio.status).toBe("string");
  });

  it("builds usable context for attachment-only messages", () => {
    const plan = buildEngineUserMessageParts({
      userText: "",
      attachments: [],
      routePlan: {
        normalizedAssets: [
          {
            id: "doc-1",
            assetType: "document",
            name: "brief.docx",
            extraction: { status: "ready", text: "Quarterly results: revenue increased." },
            transport: { localPath: "/tmp/brief.docx" },
          },
        ],
        assetRoutes: [{ assetId: "doc-1", assetType: "document", mode: "extract", actions: [] }],
      },
      preflight: null,
    });

    expect(typeof plan.content).toBe("string");
    expect(plan.content).toContain("Quarterly results: revenue increased.");
    expect(plan.content).toContain("brief.docx");
  });
});
