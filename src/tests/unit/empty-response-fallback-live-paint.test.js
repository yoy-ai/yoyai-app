/**
 * Empty-response fallback must be PAINTED LIVE, not only returned — "no reply, no error" (Fay, 2026-12-16).
 *
 * Fleet incident (Fay, mini2): the model ran tools and returned no text. The SDK's empty-response guard
 * substituted the honest "That task didn't finish…" message in `fullText` — but that text existed ONLY in the
 * return value. Not one text chunk had ever been streamed, so the renderer opened no bubble; the stream-done
 * that followed still marked the responseId as "shown" (index-inline-stream-done.js `_sdSuppressDuplicateDone`
 * adds every stream-done's responseId), and the desktop broadcast of this very text was then thrown away by
 * index-inline-onnewchat.js DEDUP LAYER 1 ("already shown via stream-done, skipping"). The user saw a blank,
 * stuck, streaming UI; the reply was only in history.json and reappeared after a window reload.
 *
 * Contract pinned here (main side — the fix lives in the SDK seam-14 island):
 *   1. "did this run end with tools but no text?" is measured BEFORE the guard swaps the text;
 *   2. when it did: the fallback is pushed through the SAME onStream the model deltas use (so the renderer
 *      takes the normal bubble path and stream-done then carries the same text), exactly once;
 *   3. it is flagged as a failure narration (`_fullTextIsError = true`) so the quality gate, the truncation
 *      hint and the claim judge never treat it as a model answer — and that flag travels back to the caller
 *      through the return handle;
 *   4. the plain path (text WAS streamed) is untouched: no extra push, no flag.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
const SRC = readFileSync(path.join(SDK, "run-inner-stream-success.js"), "utf8");
const { INCOMPLETE, STALLED } = require(path.join(SDK, "user-facing-failure.js"));

describe("empty-response fallback — live paint contract (run-inner-stream-success.js)", () => {
  it("measures 'tools but no text' BEFORE the guard swaps fullText", () => {
    const measureAt = SRC.indexOf("const _emptyFallbackApplied = !fullText.trim() && toolsUsed.length > 0;");
    const swapAt = SRC.indexOf("buildEmptyResponseFallback({");
    expect(measureAt, "the measure line must exist").toBeGreaterThan(0);
    expect(swapAt, "the guard call must exist").toBeGreaterThan(0);
    expect(measureAt, "measured before the swap — after it, fullText is never empty").toBeLessThan(swapAt);
  });

  it("paints the fallback through onStream and flags it as a failure narration", () => {
    const block = SRC.slice(
      SRC.indexOf("if (_emptyFallbackApplied) {"),
      SRC.indexOf("if (_emptyFallbackApplied) {") + 1600,
    );
    expect(block).toContain("_fullTextIsError = true;");
    expect(block).toContain("if (onStream) onStream(fullText);");
    // exactly one live push in the whole file (a second one would double-paint the bubble)
    expect((SRC.match(/onStream\(fullText\)/g) || []).length).toBe(1);
  });

  it("returns the failure flag to the caller through the return handle", () => {
    expect(SRC).toContain("fullTextIsError: _fullTextIsError,");
  });

  it("the done signal still precedes the live push (relay only latches a flag on null; stream-done is flushed after run returns)", () => {
    expect(SRC.indexOf("onStream(null); // null = done signal")).toBeLessThan(SRC.indexOf("onStream(fullText)"));
  });

  it("the guard itself still returns the honest STALLED text for tools-with-no-text", () => {
    const { buildEmptyResponseFallback } = require(path.join(SDK, "empty-response-guard.js"));
    expect(
      buildEmptyResponseFallback({
        fullText: "   ",
        toolsUsed: ["shell"],
        _consecutiveErrorSteps: 0,
        ERROR_LOOP_THRESHOLD: 3,
      }),
    ).toBe(STALLED);
    expect(
      buildEmptyResponseFallback({
        fullText: "real answer",
        toolsUsed: ["shell"],
        _consecutiveErrorSteps: 0,
        ERROR_LOOP_THRESHOLD: 3,
      }),
    ).toBe("real answer");
    expect(INCOMPLETE.trim().length).toBeGreaterThan(20);
  });
});
