import { describe, expect, it } from "vitest";

const { buildEngineUserMessageParts } = require("../../ai/engine");

/**
 * [#327 P0 — Charles 10:56 follow-up] NULL routePlan inline guard.
 *
 * W1121 fixed the "asset absent from routeByAssetId" hole (empty assetRoutes
 * inside an otherwise-present routePlan). The REMAINING hole is upstream of
 * that: when routePlan itself is null/absent (Z2 fallback path, engine direct
 * calls, any caller that skips routing), `buildEngineUserMessageParts` reads
 * ONLY `routePlan.normalizedAssets` — the `attachments` argument, which in
 * that path carries the normalizer's `extraction.text` verbatim, is never
 * consulted for content. The model then receives the filename placeholder
 * and ZERO bytes of the file — the exact "user attaches a file, model answers
 * as if no file exists" family (#53 / #327).
 *
 * This test pins the fix: attachments with extraction.text ready MUST reach
 * the assembled user message even when routePlan is null. Characterization of
 * pre-fix behaviour: FAILS (sentinel absent) — verified RED before fix.
 */
describe("#327 null routePlan still inlines extraction text", () => {
  it("inlines attachment extraction.text when routePlan is null", () => {
    const SENTINEL = "NULLPLAN-SENTINEL-K9D2V";
    const plan = buildEngineUserMessageParts({
      userText: "what is in this file?",
      attachments: [
        {
          type: "file",
          name: "notes.txt",
          mimeType: "text/plain",
          localPath: "/tmp/notes.txt",
          assetType: "document",
          id: "asset_nullplan_1",
          extraction: { status: "ready", text: `the marker is ${SENTINEL}`, truncated: false },
          transport: { localPath: "/tmp/notes.txt" },
        },
      ],
      routePlan: null,
      preflight: null,
      recentAssetHandles: [],
      attachmentManifest: null,
    });

    const content = typeof plan.content === "string" ? plan.content : JSON.stringify(plan.content);
    expect(content).toContain(SENTINEL);
  });

  it("does NOT duplicate text when routePlan already carries the same asset", () => {
    const SENTINEL = "NULLPLAN-SENTINEL-K9D2V";
    const att = {
      type: "file",
      name: "notes.txt",
      mimeType: "text/plain",
      localPath: "/tmp/notes.txt",
      assetType: "document",
      id: "asset_nullplan_1",
      extraction: { status: "ready", text: `the marker is ${SENTINEL}`, truncated: false },
      transport: { localPath: "/tmp/notes.txt" },
    };
    const plan = buildEngineUserMessageParts({
      userText: "what is in this file?",
      attachments: [att],
      routePlan: { normalizedAssets: [att], assetRoutes: [] },
      preflight: null,
      recentAssetHandles: [],
      attachmentManifest: null,
    });

    const content = typeof plan.content === "string" ? plan.content : JSON.stringify(plan.content);
    const occurrences = content.split(SENTINEL).length - 1;
    expect(occurrences).toBe(1); // exactly once — no double-inlining
  });
});
