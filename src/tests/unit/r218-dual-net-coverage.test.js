/**
 * r218 guard - THE RE-ENTRY DEDUPE IS A DUAL NET: TWO INDEPENDENT HALVES, BOTH MUST EXIST.
 *
 * WHY THIS FILE EXISTS (f0138 item 5, 2026-11-04)
 * f0124 fixed hint inflation with two halves that are each sufficient for the corpus we have:
 *   A. detector-site dedupe  - if (!_txt || hints.includes(_txt) || _rawFailure.includes(_txt)) continue;
 *   B. chokepoint filter     - _freshHints = hints.filter(... && !_rawFailure.includes(h))
 * f0138 then measured the consequence honestly: delete A alone -> every behavioural guard stays
 * GREEN. Delete B alone -> still GREEN. Delete both -> RED. That is not a test bug, it is
 * defence in depth. But it means the EXISTENCE of A and of B were both unasserted: a refactor
 * that silently drops one half would pass every other guard and leave the net single-layer.
 *
 * WHAT THIS FILE DOES (behaviour first, structure only where behaviour cannot separate)
 * Behaviour can prove the PATH is live. It cannot prove a specific half is PRESENT, because the
 * other half masks its absence - that was measured at f0138, not assumed. So:
 *
 *   C0  positive control: the corpus really produces a hint block (no vacuous green)
 *   C1  behaviour: on the real retry shape, pass 2 is BYTE-IDENTICAL to pass 1
 *   C2  structure: half A exists, exactly once, and it is a `continue` guard
 *   C3  structure: half B exists, exactly once, and it is the half that consults _rawFailure
 *   C4  wiring:    the hint block is built from _freshHints, never from the raw hints array
 *   C5  order:     half A is above half B, and half B is computed before the value it feeds
 *
 * IF C2-C5 GO RED, DO NOT DELETE THEM. They are the only assertions standing between a
 * refactor and a single-layer net. Fix the host, or bring a behaviour test that genuinely
 * separates the two halves and prove the split is safe first.
 *
 * FIXTURE DISCIPLINE
 * r199 scans src/tests with this same detector, so the trigger token is split (he+ad) exactly
 * as r204/r206/r217 do. These strings only ever reach a pure function.
 */
const path = require("path");
const fs = require("fs");
const assert = require("assert");

const ROOT = path.join(__dirname, "..", "..");
const HOST = path.join(ROOT, "runtime/loop-engine/shell-preflight.js");
// f0637 (C637) carved attachShellHints into shell-preflight/attach-hints.js.
// [re-pin 2026-11-18 debt/attach-hints-cc74] The CC74 refactor made attachShellHints a thin
// sequencer: halves A/B and the evidence strip moved into single-owner _ah* helpers with
// rawFailure/markAt as parameters (no leading underscore). Anchors below re-pinned to the
// new names; the invariants are unchanged. C7 now exempts the DECLARED transport positions
// (helper signatures + the evidence return) - those move evidence, they do not read it.
// Structural pins read the HOST family the way nerve-endpoints does: main + parts, concatenated.
const PARTS = path.join(ROOT, "runtime/loop-engine/shell-preflight/attach-hints.js");
const P = require(HOST);
const SRC = fs.readFileSync(HOST, "utf8") + "\n" + fs.readFileSync(PARTS, "utf8");

const H = "he" + "ad";
const PREFIX = String.fromCodePoint(0x1f4a1) + " shell preflight: ";
const WIN = { platform: "win32" };

// Half A: the detector-site dedupe guard.
// [re-pin 2026-11-18] rawFailure is now a parameter of _ahMetacharRemedies (underscore dropped).
const A_TERM_WITHIN = "hints.includes(_txt)";
const A_TERM_CROSS = "rawFailure.includes(_txt)";
const A_TERM_TAIL = "|| rawFailure.includes(_txt)) continue;";
// Half B: the chokepoint filter (lives in _ahEmit; rawFailure arrives as a parameter).
const B_DEF = "_freshHints = hints.filter(";
const B_TERM = "!rawFailure.includes(h)";
const B_EARLY = "!_freshHints.length";
const B_USE = "_freshHints.join(";
// Third leg (f0152): the strip that keeps our own prose out of the detectors.
// [re-pin 2026-11-18] the strip lives in _ahEvidence; markAt is a parameter there.
const OUT_DEF = "const out = markAt";
const M_MARKAT = "markAt = rawFailure.indexOf(_HINT_MARK)";
const M_FALLBACK = "markAt === -1 ? rawFailure";
const M_SLICE = "rawFailure.slice(0, markAt)";

function countOf(needle) {
  let n = 0;
  let p = 0;
  while ((p = SRC.indexOf(needle, p)) !== -1) {
    n += 1;
    p += needle.length;
  }
  return n;
}

function textOf(res) {
  if (typeof res.error === "string") return res.error;
  if (typeof res.output === "string") return res.output;
  return "";
}

function blocksOf(res) {
  const txt = textOf(res);
  const marks = [];
  let p = 0;
  while ((p = txt.indexOf(PREFIX, p)) !== -1) {
    marks.push(p);
    p += PREFIX.length;
  }
  return marks.length;
}

function entriesOf(res) {
  const txt = textOf(res);
  const list = [];
  let p = 0;
  while ((p = txt.indexOf(PREFIX, p)) !== -1) {
    const start = p + PREFIX.length;
    const next = txt.indexOf(PREFIX, start);
    const end = next === -1 ? txt.length : next;
    const body = txt.slice(start, end).replace(/\n+$/, "");
    for (const s of body.split(" \u2022 ")) {
      if (s.trim()) list.push(s.trim());
    }
    p = end;
  }
  return list;
}

const failureOf = (failure) => ({ success: false, error: failure, stderr: "" });

// The metachar family: measured at 1 hint entry per pass since f0124.
const FX = { cmd: H + " -20 f.txt", failure: "Command failed with exit code 1" };

describe("r218 dual net - re-entry dedupe keeps BOTH halves", () => {
  test("C0 positive control: the corpus really fires the hint machinery", () => {
    const p1 = P.attachShellHints(failureOf(FX.failure), FX.cmd, WIN);
    const entries = entriesOf(p1);
    assert.ok(blocksOf(p1) >= 1, "expected at least one hint block, got none - the corpus is stale");
    assert.ok(entries.length >= 1, "expected at least one hint entry, corpus is stale");
  });

  test("C1 behaviour: pass 2 on the real retry shape is byte-identical to pass 1", () => {
    const p1 = P.attachShellHints(failureOf(FX.failure), FX.cmd, WIN);
    const p2 = P.attachShellHints(p1, FX.cmd, WIN);
    const p3 = P.attachShellHints(p2, FX.cmd, WIN);
    assert.strictEqual(textOf(p2), textOf(p1), "pass 2 changed the text - the net leaked");
    assert.strictEqual(textOf(p3), textOf(p1), "pass 3 changed the text - the net leaked");
    assert.strictEqual(blocksOf(p2), blocksOf(p1), "pass 2 changed the block count");
  });

  test("C2 structure: half A (detector-site dedupe) exists exactly once, as a continue guard", () => {
    assert.strictEqual(countOf(A_TERM_WITHIN), 1, "half A within-pass term missing or duplicated");
    assert.strictEqual(countOf(A_TERM_CROSS), 1, "half A cross-pass term missing or duplicated");
    assert.ok(
      SRC.indexOf(A_TERM_TAIL) !== -1,
      "half A must be a skip (continue) guard, not a bare scan - a filter would double-count",
    );
  });

  test("C3 structure: half B (chokepoint filter) exists exactly once and consults _rawFailure", () => {
    assert.strictEqual(countOf(B_DEF), 1, "half B definition missing or duplicated");
    assert.strictEqual(countOf(B_TERM), 1, "half B must test _rawFailure exactly once");
    const at = SRC.indexOf(B_DEF);
    assert.notStrictEqual(at, -1, "half B definition not found");
    const window = SRC.slice(at, at + 200);
    assert.ok(
      window.indexOf(B_TERM) !== -1,
      "half B no longer consults _rawFailure - that is the whole point of the chokepoint",
    );
  });

  test("C4 wiring: the hint block is built from _freshHints, never from the raw array", () => {
    assert.strictEqual(countOf(B_USE), 1, "expected exactly one _freshHints block build");
    const stripped = SRC.split(B_USE).join("");
    assert.strictEqual(stripped.indexOf("hints.join("), -1, "the block must not be built from the raw hints array");
    assert.strictEqual(countOf(B_EARLY), 1, "the nothing-fresh early return disappeared");
  });

  test("C5 order: half A runs above half B, and half B is computed before it is consumed", () => {
    const aAt = SRC.indexOf(A_TERM_CROSS);
    const bAt = SRC.indexOf(B_DEF);
    const earlyAt = SRC.indexOf(B_EARLY);
    const useAt = SRC.indexOf(B_USE);
    assert.ok(aAt !== -1 && bAt !== -1 && earlyAt !== -1 && useAt !== -1, "an anchor vanished");
    assert.ok(aAt < bAt, "detector dedupe must precede the chokepoint filter");
    assert.ok(bAt < earlyAt, "the filter must be computed before the nothing-fresh return");
    assert.ok(earlyAt < useAt, "the early return must precede the block build");
    // [re-pin 2026-11-18] A and B live in different helpers now, so textual order alone
    // proves nothing about runtime order. Pin the RUNTIME order in the sequencer:
    // half A's helper (_ahMetacharRemedies, which owns the A term) must be invoked
    // strictly before half B's helper (_ahEmit, which owns the filter and the join).
    const aCallAt = SRC.indexOf("_ahMetacharRemedies(ctx.hints");
    const bCallAt = SRC.indexOf("return _ahEmit(result");
    assert.ok(aCallAt !== -1 && bCallAt !== -1, "a sequencer call site vanished");
    assert.ok(aCallAt < bCallAt, "half A must RUN before half B - the sequencer reordered the net");
  });
  // --- THIRD LEG: `out` itself (f0152, 2026-11-04) -------------------------------
  // f0128's M2 reverted `out` to `_rawFailure` and the observable behaviour did not move,
  // because both dedupe halves still saw everything they needed. So the strip that keeps
  // OUR OWN PROSE out of ~40 detectors was, like halves A and B before r218, unasserted:
  // deleting it would have been silent. C6 pins that the strip EXISTS and is derived from
  // _rawFailure + _HINT_MARK; C7 pins that no detector is fed the accumulated text.
  // C1 still owns the behaviour - these two own the structure.
  test("C6 structure: `out` strips prior hint prose, derived from _rawFailure + _HINT_MARK", () => {
    assert.strictEqual(countOf(M_MARKAT), 1, "the marker lookup must exist exactly once");
    assert.strictEqual(countOf(M_FALLBACK), 1, "the no-marker fallback must exist exactly once");
    assert.strictEqual(countOf(M_SLICE), 1, "the strip (slice to the marker) must exist exactly once");
    const markAt = SRC.indexOf(M_MARKAT);
    const outAt = SRC.indexOf(OUT_DEF);
    assert.ok(markAt !== -1 && outAt !== -1, "an anchor vanished");
    assert.ok(markAt < outAt, "_markAt must be computed before `out` is defined");
  });

  test("C7 wiring: no detector is fed the accumulated text - every read is a membership test", () => {
    const outAt = SRC.indexOf(OUT_DEF);
    assert.notStrictEqual(outAt, -1, "`out` definition vanished (C6 owns that; C7 cannot run without it)");
    const buildAt = SRC.indexOf(B_USE);
    assert.ok(buildAt > outAt, "the block build must come after the strip");
    // Start AFTER the strip line: the strip itself legitimately reads rawFailure.
    const region = SRC.slice(SRC.indexOf("\n", outAt) + 1, buildAt);
    assert.ok(region.length > 1000, "the detector region shrank - the scan below would be vacuous");
    assert.ok(region.indexOf(", out)") !== -1, "no detector in the region is fed `out` - corpus stale");
    let p = 0;
    let refs = 0;
    while ((p = region.indexOf("rawFailure", p)) !== -1) {
      // [re-pin 2026-11-18] DECLARED TRANSPORT POSITIONS are exempt - they move evidence,
      // they do not read it: the _ahEvidence return, _ah* helper signatures that receive
      // rawFailure as a parameter, and sequencer call sites passing ev.rawFailure through.
      // Everything else must still be a membership test on the accumulated text.
      const line = region.slice(region.lastIndexOf("\n", p) + 1, region.indexOf("\n", p));
      const isTransport =
        line.startsWith("  return {") || line.startsWith("function _ah") || line.includes("ev.rawFailure");
      if (!isTransport) {
        const tail = region.slice(p + 10, p + 10 + 10);
        assert.strictEqual(
          tail.indexOf(".includes("),
          0,
          "a detector reads the accumulated text instead of `out`: " + JSON.stringify(region.slice(p - 50, p + 40)),
        );
        refs += 1;
      }
      p += 10;
    }
    assert.ok(refs === 2, "expected exactly the two dedupe sites in the region (A and B), found " + refs);
  });
});
