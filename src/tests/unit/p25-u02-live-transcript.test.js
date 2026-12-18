// p25-U02 — live chunked transcript harness (Boss directive 2026-11-05)
// While the user speaks (tap-vad or hold), every ~2.5s we re-run inference on
// the audio accumulated so far via the warm whisper-server and paint the
// growing transcript into the typing field (replace-last-partial semantics).
// This harness executes the REAL decision logic (_u02ShouldFirePartial /
// _u02NormalizePartial / _u02MakeAnchors / _u02AnchorsIntact / _u02ApplyPartial
// / _u02FinalTranscript) extracted from speech-to-text.js, plus locks the
// wiring (timeslice, teardown, final-replace, opt-out) against regressions.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const stt = read("src/renderer/js/speech-to-text.js");
const live = read("src/renderer/js/speech-to-text-live.js"); // AME C639: _u02 family carved out

function extract(name) {
  const re = new RegExp("^(?:async )?function " + name + "\\(([^)]*)\\) \\{[\\s\\S]*?\\n\\}", "m");
  const m = live.match(re); // AME C639: _u02 funcs now in speech-to-text-live.js
  if (!m) throw new Error("function " + name + " not found in speech-to-text.js");
  return new Function("return " + m[0] + ";")();
}

const shouldFire = extract("_u02ShouldFirePartial");
const normalize = extract("_u02NormalizePartial");
const makeAnchors = extract("_u02MakeAnchors");
const anchorsIntact = extract("_u02AnchorsIntact");
const applyPartial = extract("_u02ApplyPartial");

function baseState(over) {
  return Object.assign(
    {
      stopped: false,
      disconnected: false,
      inflight: false,
      startedAt: 0,
      lastFireMs: 0,
      intervalMs: 2500,
      minBytes: 8000,
      maxMs: 120000,
      bytesSeen: 0,
    },
    over || {},
  );
}

describe("U02 wiring — recorder cadence, teardown, final replace", () => {
  it("recorder starts with a 1s timeslice so chunks stay fresh", () => {
    expect(stt).toContain("_mediaRecorder.start(1000)");
    expect(stt).not.toContain("_mediaRecorder.start();");
  });

  it("recording start wires the live monitor", () => {
    expect(stt).toContain("_u02StartLive(input, langCode, langAlt)");
  });

  it("stopSTT tears down the live timer (anchor data kept for final)", () => {
    const m = stt.match(/function stopSTT\(\) \{[\s\S]*?\n\}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("_u02StopLive()");
  });

  it("final transcript prefers live-replace over cursor insert", () => {
    expect(stt).toContain("if (input && _u02FinalTranscript(input, result.transcript)) {");
  });

  it("empty final clears a ghost partial", () => {
    expect(stt).toContain('_u02FinalTranscript(input, ""); // p25-U02: clear ghost partial');
  });

  it("opt-out flag is yoy-stt-live (default ON)", () => {
    const m = live.match(/function _u02LiveEnabled\(\) \{[\s\S]*?\n  \}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain('"yoy-stt-live"');
    expect(m[0]).toContain('!== "0"');
  });

  it("partials reuse the same stt:transcribe-local IPC as finals", () => {
    expect(
      // AME C639: pipeline invocations now span facade + live module
      (stt.match(/stt:transcribe-local/g) || []).length + (live.match(/stt:transcribe-local/g) || []).length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("U02 _u02ShouldFirePartial — cadence gating simulation", () => {
  it("fires only after the full interval has elapsed", () => {
    const st = baseState({ startedAt: 1000, lastFireMs: 3500, bytesSeen: 99999 });
    expect(shouldFire(st, 4000)).toBe(false); // 500ms since last — too soon
    expect(shouldFire(st, 6000)).toBe(true); // 2.5s elapsed
  });

  it("first fire bootstraps lastFireMs from startedAt (lead-in respected)", () => {
    const st = baseState({ startedAt: 1000, lastFireMs: 0, bytesSeen: 99999 });
    expect(shouldFire(st, 2000)).toBe(false); // 1s in — lead-in
    expect(shouldFire(st, 3600)).toBe(true); // 2.6s in — first partial
  });

  it("never fires when stopped (stopSTT ran) or disconnected (user edited)", () => {
    expect(shouldFire(baseState({ stopped: true, bytesSeen: 99999, lastFireMs: 1 }), 999999)).toBe(false);
    expect(shouldFire(baseState({ disconnected: true, bytesSeen: 99999, lastFireMs: 1 }), 999999)).toBe(false);
  });

  it("never double-fires while an inference is in flight", () => {
    const st = baseState({ inflight: true, lastFireMs: 1, bytesSeen: 99999 });
    expect(shouldFire(st, 999999)).toBe(false);
  });

  it("waits for enough audio before the first partial (minBytes)", () => {
    const st = baseState({ startedAt: 0, lastFireMs: 1, bytesSeen: 7999 });
    expect(shouldFire(st, 100000)).toBe(false);
    st.bytesSeen = 8000;
    expect(shouldFire(st, 100000)).toBe(true);
  });

  it("gives up past the safety ceiling (maxMs)", () => {
    const st = baseState({ startedAt: 0, lastFireMs: 1, bytesSeen: 99999, maxMs: 60000 });
    expect(shouldFire(st, 59999)).toBe(true);
    expect(shouldFire(st, 60001)).toBe(false);
  });

  it("null/undefined state never fires", () => {
    expect(shouldFire(null, 12345)).toBe(false);
  });
});

describe("U02 partial text + anchor semantics", () => {
  it("normalizes whisper whitespace/newline spam in partials", () => {
    expect(normalize("  你好\n\n  hello \n world  ")).toBe("你好 hello world");
    expect(normalize(null)).toBe("");
    expect(normalize(undefined)).toBe("");
  });

  it("anchors capture pre/post with deterministic spacing", () => {
    expect(makeAnchors("abc", 3, 3)).toEqual({ pre: "abc ", post: "" });
    expect(makeAnchors("abc def", 3, 3)).toEqual({ pre: "abc ", post: " def" });
    expect(makeAnchors("abc", 99, 99)).toEqual({ pre: "abc ", post: "" }); // clamped
    expect(makeAnchors("", 0, 0)).toEqual({ pre: "", post: "" });
    // mid-text selection (STT inserted at an earlier caret) is preserved
    expect(makeAnchors("a b c", 3, 3)).toEqual({ pre: "a b ", post: " c" });
  });

  it("anchorsIntact detects user edits that would corrupt composition", () => {
    const anc = makeAnchors("hello ", 6, 6); // { pre: "hello ", post: "" }
    expect(anchorsIntact(anc.pre, anc.post, "hello 你好")).toBe(true);
    expect(anchorsIntact(anc.pre, anc.post, "hellO 你好")).toBe(false); // user edited prefix
    const anc2 = makeAnchors("a b", 3, 3); // post: " c"-style suffix
    const anc3 = { pre: "a ", post: " z" };
    expect(anchorsIntact(anc3.pre, anc3.post, "a mid z")).toBe(true);
    expect(anchorsIntact(anc3.pre, anc3.post, "a mid x")).toBe(false); // suffix moved
  });

  it("applyPartial composes pre + text + post deterministically", () => {
    expect(applyPartial("hello ", "", " 你好")).toBe("hello  你好");
    expect(applyPartial("hello ", " world", "你好")).toBe("hello 你好 world");
  });

  it("full partial lifecycle: anchors → apply → intact → final replace", () => {
    const field = { value: "notes: ", selectionStart: 7, selectionEnd: 7 };
    const anc = makeAnchors(field.value, field.selectionStart, field.selectionEnd);
    expect(anc).toEqual({ pre: "notes: ", post: "" });
    const p1 = applyPartial(anc.pre, anc.post, normalize("你好"));
    expect(anchorsIntact(anc.pre, anc.post, p1)).toBe(true);
    const p2 = applyPartial(anc.pre, anc.post, normalize("你好 hello\n\nworld"));
    expect(anchorsIntact(anc.pre, anc.post, p2)).toBe(true);
    expect(p2).toBe("notes: 你好 hello world");
    // final (possibly shorter than last partial — replace-last-partial wins)
    const fin = applyPartial(anc.pre, anc.post, normalize("你好 hello"));
    expect(fin).toBe("notes: 你好 hello");
  });
});
