/**
 * [W1110-A113] Pin test — speech-to-text-live caret-guard silent-catch sentinels
 *
 * Lane: fix/stt-live-caret-guard-sentinel-w1110
 * Guards: 2 EMPTY catch sites (L162 _u02RenderPartial / L242 _u02FinalTranscript —
 * both `input.selectionStart = input.selectionEnd = newPos` caret positioning
 * guards where input.value is ALREADY written; DOM focus/selection failure is
 * cosmetic) must stay on census vocabulary, while live-partial control flow
 * (anchors-intact bail, seq guard, inflight flag, dispatchEvent, reset) is
 * preserved byte-for-byte apart from the two sentinel comments.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "renderer", "js", "speech-to-text-live.js");
const src = readFileSync(FILE, "utf8");

describe("[W1110-A113] speech-to-text-live caret-guard pins", () => {
  it("A113-0 file surface: 246-line carve, _u02 family intact", () => {
    // [beat 0331] exact line-count pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). A line count is a forgeable proxy: a
    // same-length content change kept it GREEN. Re-pin a sanctioned refactor
    // via YOY_PIN_UPDATE=1 in the same PR; structural assertions stay unconditional.
    expectPinSnapshot("w1110-a113-stt-live-caret", snapshotOf(src), {
      context: { retires: "exact line-count pin (247)", file: "w1110-a113-stt-live-caret-guard-sentinel.test.js" },
    });
    for (const fn of [
      "_u02LiveEnabled", "_u02ShouldFirePartial", "_u02NormalizePartial",
      "_u02MakeAnchors", "_u02AnchorsIntact", "_u02ApplyPartial",
      "_u02ResetLive", "_u02StopLive", "_u02StartLive",
      "_u02RenderPartial", "_u02FirePartial", "_u02FinalTranscript",
    ]) {
      expect(src).toContain(`function ${fn}`);
    }
    expect(src).toContain("var _u02Live = {");
  });

  it("A113-1 L162 render-partial caret guard: on-vocab sentinel, focus() path", () => {
    const m = src.match(/input\.focus\(\);\s*\n\s*\} catch \(_\) \{[^\n]*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("partial paint");
  });

  it("A113-2 L242 final-transcript caret guard: on-vocab sentinel (no focus call)", () => {
    const m = src.match(/input\.selectionStart = input\.selectionEnd = newPos;\s*\n\s*\} catch \(_\) \{[^\n]*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("final transcript");
  });

  it("A113-3 regression guard: zero silent catches remain in this file", () => {
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/); // no empty catch of any binder
    const offVocab = src.match(/catch\s*\([^)]*\)\s*\{\s*\/\*(?![^*]*(best-effort|intentional|optional|non-fatal|expected|cleanup|safe to ignore|not an error|rethrow:))[^*]*\*\/\s*\}/);
    expect(offVocab).toBeNull();
  });

  it("A113-4 control-flow pin: live-partial mechanics unchanged", () => {
    expect(src).toContain("input.value = _u02ApplyPartial(st.pre, st.post, text);"); // partial paint intact
    expect(src).toContain("st.disconnected = true;"); // mid-edit bail intact
    expect(src).toContain('input.dispatchEvent(new Event("input", { bubbles: true }));'); // UI notify (both sites)
    expect(src).toContain("if (!st.active || st.stopped || mySeq !== st.seq) return;"); // late-landing seq guard
    expect(src).toContain('console.debug("[renderer:stt-live] partial inference failed", e);'); // inference error still surfaced
    expect(src).toContain("_u02Live.timer = setInterval(_u02FirePartial, 500);"); // 500ms tick retained
    expect(src).toContain("return true;"); // final handled-path return retained
  });
});
