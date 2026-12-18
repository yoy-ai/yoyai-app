/**
 * p25-u04-newline-collapse-redos.test.js — linear-time guarantee + parity
 * fixtures for _collapseNewlineSpam (whisper transcript sanitiser).
 *
 * House style (same as p25-u04-dictation-sanitizer): extract the REAL function
 * from the REAL production file and behaviour-test it — no reimplementation.
 *
 * Two things are pinned here:
 *   1. R1 — the trailing-punct-run strip must stay LINEAR. It used to be
 *      /(?:[.。,，!?！？~～][\s]*){4,}$/ whose unbounded [\s]* inside a {4,}
 *      repetition backtracks quadratically: 100KB of punctuation = 22.5s of
 *      blocking main-process work on unbounded attacker-influenced audio text.
 *   2. R2 — exact parity fixtures, INCLUDING a pre-existing asymmetry that is
 *      preserved on purpose: a punct-only LINE may be any of ".。,，、!?！？~～"
 *      (、 included), but the trailing-run strip excludes 、.
 */
const fs = require("fs");
const path = require("path");

const PART = path.resolve(__dirname, "../../ipc/stt-local-transcribe.js");
const src = fs.readFileSync(PART, "utf8");

function loadCollapse() {
  // [T2-BD 2026-11-16] _collapseNewlineSpam is now a one-line composition of three module-level
  // helpers (_stripTrailingPunctRun / _dropPunctOnlyLines / _collapseNewlineRuns). Slicing only the
  // composite made the eval'd function reference a helper that was not in the slice, so all five
  // tests died with `_stripTrailingPunctRun is not defined` — a harness failure that looked exactly
  // like a ReDoS regression. Extract from the first helper the composition needs through to the end
  // of the composite, so the test still exercises the REAL production functions.
  const startMarkers = [
    "function _stripTrailingPunctRun",
    "function _dropPunctOnlyLines",
    "function _collapseNewlineRuns",
  ];
  const starts = startMarkers.map((m) => src.indexOf(m)).filter((i) => i >= 0);
  if (starts.length === 0) throw new Error("_collapseNewlineSpam helpers not found in production source");
  const start = Math.min(...starts);
  const endIdx = src.indexOf("function _collapseNewlineSpam");
  if (endIdx < 0) throw new Error("_collapseNewlineSpam not found in production source");
  const close = src.indexOf("\n}\n", endIdx);
  if (close < 0) throw new Error("_collapseNewlineSpam body not terminated as expected");
  const chunk = src.slice(start, close + 2);
  return new Function(`${chunk}; return _collapseNewlineSpam;`)();
}

describe("p25-U04b — _collapseNewlineSpam is linear (ReDoS-hardened)", () => {
  const collapse = loadCollapse();

  test("G1: production source has no nested-quantifier tail regex left", () => {
    // the two ReDoS shapes that were removed must not come back
    expect(src).not.toContain("(?:[.。,，!?！？~～][\\s]*){4,}$");
    expect(src).not.toContain("\\n(?:[ \\t]*\\n){2,}");
  });

  test("R1: 100KB punctuation run completes fast (was 22.5s)", () => {
    const evil = `${"!".repeat(100000)}a`;
    const t0 = process.hrtime.bigint();
    const out = collapse(evil);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    expect(out).toBe(evil); // <4 puncts reachable-to-end → untouched
    // generous bound: linear impl ~0.3ms, old quadratic impl ~22000ms
    expect(ms).toBeLessThan(500);
  });

  test("R1b: 100KB 'punct + space' run completes fast (was 11.1s)", () => {
    const evil = `${". ".repeat(50000)}a`;
    const t0 = process.hrtime.bigint();
    collapse(evil);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    expect(ms).toBeLessThan(500);
  });

  test("R2: parity fixtures (whisper padding + punct lines)", () => {
    expect(collapse("hello\n\n\n.\n")).toBe("hello\n"); // 3+ newlines + punct line
    expect(collapse("a\n\n\nb")).toBe("a\nb");
    expect(collapse("a\n \n \nb")).toBe("a\nb");
    expect(collapse("a\n\nb")).toBe("a\n\nb"); // 2 newlines untouched
    expect(collapse("a\n.\nb")).toBe("a\nb");
    expect(collapse("a\r\n\r\n\r\nb")).toBe("a\nb");
    expect(collapse(" ")).toBe(" ");
    expect(collapse("a\n\n")).toBe("a\n\n");
  });

  test("R2b: trailing punct run needs 4+ and strips whitespace inside it", () => {
    expect(collapse("b. . . .\n")).toBe("b");
    expect(collapse("b!?！？")).toBe("b");
    expect(collapse("b. . .")).toBe("b. . ."); // only 3 puncts
  });

  test("R2c: pre-existing asymmetry — 、 counts for punct-only LINES only", () => {
    // punct-only line may be 、 → the line is dropped
    expect(collapse("a\n、\nb")).toBe("a\nb");
    // but a trailing run of 、 is NOT stripped (tail set excludes 、)
    expect(collapse("b、、、、")).toBe("b、、、、");
  });
});
