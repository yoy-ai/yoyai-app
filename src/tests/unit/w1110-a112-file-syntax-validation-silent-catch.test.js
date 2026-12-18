/**
 * [W1110-A112] Pin test — file-syntax-validation silent-catch sentinels
 *
 * Lane: fix/file-syntax-validation-silent-catch-w1110-v2
 * Guards: 2 EMPTY catch sites (L193 .js branch / L229 .py branch — both
 * `finally { try { fs.unlinkSync(tmpFile) } catch (_) {} }` temp-file cleanup
 * after a syntax-check verdict is already computed) must stay on census
 * vocabulary so the cleanup swallow is explicit, while the real verdict paths
 * (node --check failure, py_compile failure, tooling-unavailable fallback,
 * on-unexpected-error allow-write) keep their original control flow.
 *
 * The census vocabulary is NOT spelled out here: it is owned by
 * scripts/audit-silent-catch.cjs and re-exported as SENTINEL via
 * helpers/silent-catch-common.js. This file derives every "on-vocab" decision
 * from that export, so the pin can never drift from the audit again.
 *
 * [debt beat 10:41] The three remaining hand-copied shapes are now single
 * owners too: CLEANUP_SWALLOW (the swallow regex was spelled twice — once as
 * the tail of A112-1's structural regex, once re-typed in A112-2's global
 * census, so the structural pin and the census could disagree), MIN_VOCAB_HITS
 * (the `>= 2` threshold was a literal in two tests), and expectPresent (13
 * `expect(src).toContain(...)` calls across A112-0/A112-4). Assertions and
 * test names are unchanged — this is a spelling consolidation, not a
 * weakening: the equivalence was proven against the real source file.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { SENTINEL } from "./helpers/silent-catch-common.js";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tool-handlers", "file-syntax-validation.js");
const src = readFileSync(FILE, "utf8");

// SENTINEL is a flat alternation (no nested groups), so splitting on "|" yields
// the audit's word list itself — one owner, zero hand-copied vocabularies.
const VOCAB = SENTINEL.source.split("|");
const onVocab = (text) => VOCAB.filter((w) => new RegExp(w, "i").test(text));

// Single owner for the swallow shape `catch (_) { /* … */ }` — comment-only body (no `;`), single-line or wrapped.
// A112-1 embeds it in a structural regex; A112-2 counts every instance.
const CLEANUP_SWALLOW_SRC = String.raw`catch \(_\) \{[^{};]*\}`;

// Single owner for "how many audit words must a swallow carry to count as
// explicitly explained" — both on-vocab pins read this instead of `2`.
const MIN_VOCAB_HITS = 2;

// Single owner for presence pins: a needle list, so a dropped assertion is a
// deleted row rather than a silently absent line.
const expectPresent = (...needles) => {
  for (const needle of needles) expect(src).toContain(needle);
};

// Single owner for the on-vocab gate applied to a captured swallow.
const expectOnVocab = (text) => expect(onVocab(text).length).toBeGreaterThanOrEqual(MIN_VOCAB_HITS);

describe("[W1110-A112] file-syntax-validation silent-catch pins", () => {
  it("A112-0 file surface: 262-line split, family intact", () => {
    // [beat 0331] exact line-count pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). A line count is a forgeable proxy: a
    // same-length content change kept it GREEN. Re-pin a sanctioned refactor
    // via YOY_PIN_UPDATE=1 in the same PR; structural assertions stay unconditional.
    expectPinSnapshot("w1110-a112-file-syntax-validation", snapshotOf(src), {
      context: { retires: "exact line-count pin (263)", file: "w1110-a112-file-syntax-validation-silent-catch.test.js" },
    });
    expectPresent(
      "function applySyntaxValidationMixin(ToolExecutor)",
      "function _yoyPyBin()",
      "module.exports = { applySyntaxValidationMixin };",
      "_syntaxFailureResult",
      "_isToolingLaunchFailure",
      "_PY_SYNTAX_PROBE",
    );
  });

  it("A112-1 L193 .js temp-cleanup swallow: on-vocab sentinel inside braces (no bare catch)", () => {
    const m = src.match(
      new RegExp(
        String.raw`_syntaxFailureResult\(e, filePath, tmpFile\);[\s\S]{0,120}?finally \{\s*\n\s*try \{\s*\n\s*boundary\.remove\(tmpFile\);[^\n]*\s*\}?\s*` +
          CLEANUP_SWALLOW_SRC,
      ),
    );
    expect(m).not.toBeNull();
    expectOnVocab(m[0]); // audit vocabulary, not literals
  });

  it("A112-2 L229 .py temp-cleanup swallow: on-vocab sentinel inside braces", () => {
    // Both branches end with the same single-line finally/unlinkSync cleanup shape.
    const cleanupSwallows = src.match(new RegExp(CLEANUP_SWALLOW_SRC, "g")) || [];
    expect(cleanupSwallows.length).toBe(2); // exactly the two temp-file cleanup sites, no more
    for (const site of cleanupSwallows) expectOnVocab(site);
  });

  it("A112-3 regression guard: zero silent catches remain in this file", () => {
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/); // no empty catch of any binder
    // Negative lookahead uses the audit's own alternation: a comment is off-vocab
    // only if it carries none of the audit's words.
    const offVocab = src.match(
      new RegExp(`catch\\s*\\([^)]*\\)\\s*\\{\\s*\\/\\*(?![^*]*(?:${SENTINEL.source}))[^*]*\\*\\/\\s*\\}`),
    );
    expect(offVocab).toBeNull();
  });

  it("A112-4 control-flow pin: verdict paths unchanged", () => {
    expectPresent(
      "skipped: true,", // py tooling-unavailable fallback intact
      "syntax not verified",
      "// On unexpected error, allow write (don't block)", // outer on-error allow-write intent intact
      "return _syntaxFailureResult(e, filePath, tmpFile);", // failure verdict still returned
      "execFileSync(", // child-process probes retained (both branches)
      "boundary.remove(tmpFile);", // cleanup retained in finally (moved to the fs owner 2026-11-17)
    );
  });
});
