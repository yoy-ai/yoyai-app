import { describe, expect, it } from "vitest";

const { buildEngineUserMessageParts } = require("../../ai/engine");

/**
 * [W1121] #327 ROOT-CAUSE PROOF TEST (Charles lead 09:32, David 09:33) — DO NOT PATCH.
 *
 * Hypothesis under test: engine-helpers-document-lines.js:_documentLineBudget
 * loops `const route = routeByAssetId.get(asset.id); if (!mode || ...) continue;`
 * so an asset WITH extraction.text but with NO entry in routeByAssetId
 * (empty assetRoutes => empty map) contributes ZERO text to the assembled
 * user message; only the "[Attached file: name (mime)]" placeholder survives
 * (engine-helpers.js placeholderLines / relay fallback).
 *
 * If this test FAILS today (sentinel absent) => hypothesis CONFIRMED, loss
 * happens at message assembly, NOT renderer->IPC.
 * If it PASSES (sentinel present) => hypothesis KILLED, loss is earlier.
 *
 * This is a characterization pin of CURRENT behaviour — flipping it on a fix
 * to #327 is expected and desired.
 */
describe("#327 unrouted extracted asset still inline", () => {
  it("inlines extraction.text for an asset absent from routeByAssetId", () => {
    const SENTINEL = "UNROUTED-SENTINEL-Q7X4M";
    const plan = buildEngineUserMessageParts({
      userText: "what is the codeword?",
      attachments: [{ name: "unrouted.txt", mimeType: "text/plain" }],
      routePlan: {
        normalizedAssets: [
          {
            id: "doc-unrouted-1",
            assetType: "document", // inferAssetType(".txt") -> "document", IS in extractableTypes
            name: "unrouted.txt",
            extraction: { status: "ready", text: `the codeword is ${SENTINEL}` },
            transport: { localPath: null },
          },
        ],
        assetRoutes: [], // EMPTY routing map — the exact suspect condition (!mode)
      },
      preflight: null,
    });

    const content = typeof plan.content === "string" ? plan.content : JSON.stringify(plan.content);
    expect(content).toContain(SENTINEL);
  });
});
