/**
 * stream-done must carry the final text when NOTHING was streamed — "no reply, no error" (Fay, 2026-12-16).
 *
 * Fleet incident (Fay, mini2, 01:37 and 10:03): the provider call died (DeepSeek 400 "lone leading
 * surrogate"), the run finished with tools but no text, and the SDK delivered the failure as the final
 * text (`yarResult.content`). The text lane's stream-done payload carried NO `fullText` (by design: the
 * renderer already has the streamed chunks), so:
 *
 *   - the renderer's no-bubble rescue never fired (it needs text: `_sdRescueNoBubble`),
 *   - `_sdSuppressDuplicateDone` still marked the responseId as "shown",
 *   - the desktop broadcast of the real final text was then deduplicated away (onNewChat LAYER 1).
 *
 * The user saw a blank, stuck view; the reply lived only in history.json until a reload.
 *
 * Contract pinned here (relay-pm-zone-steps/shared.js `buildStreamDonePayload`):
 *   1. nothing streamed  + final text  -> payload.fullText = that text (through the w1130 boundary owner)
 *   2. nothing streamed  + no text     -> payload.fullText = null (the documented "nothing to render" signal)
 *   3. something streamed              -> the payload has NO fullText key at all — the streamed path is
 *                                        byte-for-byte what it was (the renderer keeps its chunk text)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CHATROOM = path.join(__dirname, "..", "..", "chatroom");
const shared = require(path.join(CHATROOM, "relay-pm-zone-steps", "shared.js"));

const mkCtx = (everStreamed) => ({
  _yarStreamId: "s-1",
  _yarResponseId: "r-1",
  _yarT0: Date.now() - 5,
  _requestTopicId: "home",
  _yarEverStreamed: everStreamed,
});

describe("buildStreamDonePayload — final text rides along exactly when nothing was streamed", () => {
  it("nothing streamed + final text → fullText is that text", () => {
    const p = shared.buildStreamDonePayload(
      { content: "⚠️ Provider error mid-task — delivering completed work.", model: "m", provider: "p" },
      mkCtx(false),
      12,
    );
    expect(p.fullText).toBe("⚠️ Provider error mid-task — delivering completed work.");
    expect(p.streamId).toBe("s-1");
    expect(p.responseId).toBe("r-1");
    expect(p.topicId).toBe("home");
    expect(p.contextUtilization).toBe(12);
  });

  it("nothing streamed + no text → nothing to rescue-render (empty string stays empty, missing becomes null)", () => {
    expect(shared.buildStreamDonePayload({ content: "" }, mkCtx(false), 0).fullText).toBe("");
    expect(shared.buildStreamDonePayload({}, mkCtx(false), 0).fullText).toBeNull();
    expect(shared.buildStreamDonePayload(undefined, mkCtx(false), 0).fullText).toBeNull();
  });

  it("nothing streamed + content-part array → joined text (w1130 boundary normalisation)", () => {
    const p = shared.buildStreamDonePayload(
      {
        content: [
          { type: "text", text: "line A" },
          { type: "text", text: "line B" },
        ],
      },
      mkCtx(false),
      0,
    );
    expect(p.fullText).toBe("line A\nline B");
  });

  it("something streamed → NO fullText key: the streamed path is unchanged", () => {
    const p = shared.buildStreamDonePayload({ content: "the full answer" }, mkCtx(true), 0);
    expect("fullText" in p).toBe(false);
    expect(Object.keys(p).sort()).toEqual(
      [
        "contextUtilization",
        "isSmartRouted",
        "latencyMs",
        "model",
        "provider",
        "responseId",
        "routeComplexity",
        "streamComplete",
        "streamId",
        "streamStatus",
        "topicId",
        "usage",
      ].sort(),
    );
  });

  it("source contract: the hand-over is gated on _yarEverStreamed and normalised through toStreamDoneText", () => {
    const src = readFileSync(path.join(CHATROOM, "relay-pm-zone-steps", "shared.js"), "utf8");
    expect(src).toContain("if (!ctx._yarEverStreamed) {");
    expect(src).toContain("_payload.fullText = toStreamDoneText(yarResult?.content ?? null);");
  });
});
