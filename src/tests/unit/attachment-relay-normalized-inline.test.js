import { describe, expect, it } from "vitest";

const { buildRelayUserContent } = require("../../chatroom/relay-user-content");

/**
 * [W1130 #327] RED-FIRST regression test — relay/chatroom assembly path.
 *
 * The engine path (engine-helpers-document-lines) was fixed by #4293, but the
 * chatroom path still built its notes from `att.extractedText` only. The real
 * bytes live on the normalized asset (`extraction.text`), so a routed document
 * reached the model as "[Attached file: name (mime)]" with ZERO content.
 *
 * FAILS on parent (sentinel absent) — PASSES after the fix.
 */
const SENTINEL = "RELAY327-SENTINEL-K9Z2";

function makeAsset(overrides = {}) {
  return {
    id: "asset_1",
    assetType: "document",
    name: "notes.txt",
    mimeType: "text/plain",
    extraction: { status: "ready", text: `the codeword is ${SENTINEL}` },
    transport: { localPath: "/tmp/repro327/notes.txt" },
    ...overrides,
  };
}

function flatten(plan) {
  return typeof plan.userContent === "string" ? plan.userContent : JSON.stringify(plan.userContent);
}

describe("#327 relay path carries extracted bytes to the model", () => {
  it("inlines extraction.text when att.extractedText is absent", async () => {
    const asset = makeAsset();
    const plan = await buildRelayUserContent({
      userText: "what is in this file?",
      attachments: [asset],
      routePlan: {
        normalizedAssets: [asset],
        assetRoutes: [{ assetId: "asset_1", assetType: "document", mode: "inline" }],
      },
      preflight: null,
      supportsVision: false,
      recentAssetHandles: [],
    });
    const content = flatten(plan);
    expect(content).toContain(SENTINEL);
    expect(content).not.toContain("[Attached file: notes.txt (text/plain)]");
  });

  it("resolves text by name when only routePlan.normalizedAssets carries it", async () => {
    const bare = { name: "notes.txt", mimeType: "text/plain", type: "file" };
    const asset = makeAsset({ id: "doc-unrouted-9" });
    const plan = await buildRelayUserContent({
      userText: "what is in this file?",
      attachments: [bare],
      routePlan: { normalizedAssets: [asset], assetRoutes: [] },
      preflight: null,
      supportsVision: false,
      recentAssetHandles: [],
    });
    expect(flatten(plan)).toContain(SENTINEL);
  });

  it("still emits the placeholder when no text exists anywhere (no false green)", async () => {
    const dead = { name: "broken.bin", mimeType: "application/octet-stream", type: "file" };
    const plan = await buildRelayUserContent({
      userText: "read it",
      attachments: [dead],
      routePlan: {
        normalizedAssets: [
          { id: "a2", assetType: "document", name: "broken.bin", extraction: { status: "failed", text: null } },
        ],
        assetRoutes: [],
      },
      preflight: null,
      supportsVision: false,
      recentAssetHandles: [],
    });
    expect(flatten(plan)).toContain("[Attached file: broken.bin");
  });
});
