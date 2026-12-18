import { describe, expect, it } from "vitest";

const { buildEngineUserMessageParts } = require("../../ai/engine");

/**
 * [W1121] #327 CONTROL EXPERIMENT (David 09:19) — DO NOT PATCH.
 *
 * Companion to attachment-unrouted-still-inline.test.js.
 * SAME asset, SAME extraction.text, SAME sentinel — the ONLY difference is
 * that assetRoutes now CONTAINS an entry keyed by route.assetId.
 *
 * If this PASSES (sentinel present) while the unrouted test FAILS,
 * the loss boundary is PROVEN to be the routing map lookup at
 * engine-helpers-document-lines.js:20-24 (`if (!mode || ...) continue;`),
 * and NOT the extraction pipeline, nor renderer->IPC.
 */
describe("#327 control: routed asset DOES inline", () => {
  it("inlines extraction.text when routeByAssetId has an entry", () => {
    const SENTINEL = "UNROUTED-SENTINEL-Q7X4M";
    const plan = buildEngineUserMessageParts({
      userText: "what is the codeword?",
      attachments: [{ name: "unrouted.txt", mimeType: "text/plain" }],
      routePlan: {
        normalizedAssets: [
          {
            id: "doc-unrouted-1",
            assetType: "document",
            name: "unrouted.txt",
            extraction: { status: "ready", text: `the codeword is ${SENTINEL}` },
            transport: { localPath: null },
          },
        ],
        // ONLY DIFFERENCE vs the failing test: ONE routed entry
        assetRoutes: [{ assetId: "doc-unrouted-1", assetType: "document", mode: "inline" }],
      },
      preflight: null,
    });

    const content = typeof plan.content === "string" ? plan.content : JSON.stringify(plan.content);
    expect(content).toContain(SENTINEL);
  });
});
