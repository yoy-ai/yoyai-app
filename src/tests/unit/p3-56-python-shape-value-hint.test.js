/**
 * P3-56 — the shape hint still guessed WHICH kind of string it was.
 *
 * P3-50 (previous round) replaced "write it to a file first" with a shape hint
 * for `'str' object has no attribute 'get'` and friends. It worked — the hint
 * now fires on every shape row — but it overshot: it stated a conclusion the
 * traceback cannot support ("so the file is a list of strings") and told the
 * agent to dump the CONTAINER.
 *
 * Fleet evidence, 2026-10-28 18:2x, ONE agent (Fay, ame3 / KB5-039), 6 turns:
 *   the file is `data/_kb5_039_checklist.json`, a real dict of dicts whose
 *   `outputs.data` value is the STRING "site/assets/checklist-data.json" —
 *   a PATH to a sibling file, not a list of strings, not data at all.
 *   Every hint-compliant move still failed:
 *     s.get('id')      → 'str' object has no attribute 'get'
 *     list(d)[0]       → string indices must be integers
 *     json.loads(d)    → JSONDecodeError (a path is not JSON)
 *   Nothing in the hint asked the one question that settles it: what IS the
 *   value? A str is a path, JSON text, or a plain label — the type alone is
 *   silent on which, so "dump the container" keeps the guess alive.
 */

const assert = require("node:assert");
const { hintsFor } = require("../helpers/shell-hint-harness.js");

// [HERMETIC 2026-10-29] These tests must NOT depend on files that happen to
// exist on the developer machine. measuredJsonShape() reads the real path named
// in the command; when /Users/macmini1/YOY/Fay/... exists locally the measured
// branch fires, replaces the generic teaching text, and the assertions below go
// red — on CI (no Fay workspace) they pass. That is a flaky red that tells you
// nothing about the product. Pin the seam: no readable JSON ⇒ generic branch.
const MAC = { platform: "darwin", _readJson: () => null };

// ── Real fleet row (Fay / ame3, 2026-10-28T18:2x) ──────────────────────────
const AME3_CMD =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c \"\nimport json\nd=json.load(open('data/_kb5_039_checklist.json'))\nfor c in d['checks']:\n    sid=c.get('id')\"";
const AME3_GET_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 4, in <module>\n    sid=c.get('id')\n        ^^^^^\nAttributeError: 'str' object has no attribute 'get'\n[cmd] Command failed: cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c \"";

const AME3_INDEX_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 5, in <module>\n    v=c['outputs']['data']\nTypeError: string indices must be integers, not 'str'\n[cmd] Command failed: python3 -c \"...\"";

test("P3-56: a str shape error asks for the VALUE, not just the container", () => {
  const h = hintsFor(AME3_GET_ERR, AME3_CMD, MAC);
  assert.match(h, /repr\(v\)\[:200\]/, "must print the value at the failing point");
});

test("P3-56: it names the three things a str can be (path / JSON text / label)", () => {
  const h = hintsFor(AME3_GET_ERR, AME3_CMD, MAC);
  assert.match(h, /a path to another file/);
  assert.match(h, /json\.loads\(v\)/);
  assert.match(h, /stop indexing it/);
});

test("P3-56: it no longer asserts a shape the traceback cannot prove", () => {
  const h = hintsFor(AME3_GET_ERR, AME3_CMD, MAC);
  // P3-50's over-claim: the type of ONE element never proves the file layout.
  assert.ok(
    !/so the file is a list of strings/.test(h),
    "the hint must not turn one element's type into a claim about the whole file",
  );
  // …but the accurate part of P3-50 must survive (ELEMENTS, not the file).
  assert.match(h, /ELEMENTS are strings/);
});

test("P3-56: same teaching on 'string indices must be integers'", () => {
  const h = hintsFor(AME3_INDEX_ERR, AME3_CMD, MAC);
  assert.match(h, /repr\(v\)\[:200\]/);
  assert.match(h, /a path to another file/);
});

test("P3-56: non-str shapes stay short — no str-only advice leaks in", () => {
  const err =
    "Traceback (most recent call last):\n  File \"<string>\", line 3, in <module>\n    x=d['a'].get('b')\nAttributeError: 'list' object has no attribute 'get'";
  const h = hintsFor(err, AME3_CMD, MAC);
  assert.match(h, /that value is a LIST, not a dict/);
  assert.ok(!/a path to another file/.test(h), "path/JSON split is str-only noise");
});

test("P3-56: still exactly one shape hint, and still no re-save advice", () => {
  const h = hintsFor(AME3_GET_ERR, AME3_CMD, MAC);
  assert.strictEqual(h.split("data shape assumption").length - 1, 1, "one hint, not two");
  assert.ok(!h.includes("write it to a file first"), "the bug is the assumption, not the carrier");
});
