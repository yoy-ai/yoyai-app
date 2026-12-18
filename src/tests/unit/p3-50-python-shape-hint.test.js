/**
 * P3-50 — "I never looked at the file's shape": the misattributed runtime hint.
 *
 * Fleet evidence (rows copied byte-accurate from the 12h audit; 9 rows, ONE
 * agent, all the same DNA — a fresh probe per turn, each one assuming a
 * different shape for the SAME data file):
 *
 *   06:47:11  `for s in srcs: s.get('url')`     → AttributeError: 'str' object has no attribute 'get'
 *   09:39:46  `{s.get('id'): s for s in …}`     → same
 *   09:39:59  `[s.get('id') for s in srcs]`     → same
 *   10:13:11  `[c for c in q if c.get('status')]` → same
 *   01:03:59  `list(fl[0].keys())`              → AttributeError: 'str' object has no attribute 'keys'
 *   11:27:24  `if 'ramp' in s['id']`            → TypeError: string indices must be integers, not 'str'
 *
 * In every one the elements are plain strings — the accessor chain is wrong,
 * not the transport, not the quoting, not the file location. The old hint for
 * any traceback was "write it to a file first", which is advice to re-save a
 * script whose bug is its assumption (and 4 of these rows were already files).
 * The replacement names the type and forces ONE shape dump instead of another
 * guess.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

// [HERMETIC 2026-10-29] These tests must NOT depend on files that happen to
// exist on the developer machine. measuredJsonShape() reads the real path named
// in the command; when /Users/macmini1/YOY/Fay/... exists locally the measured
// branch fires, replaces the generic teaching text, and the assertions below go
// red — on CI (no Fay workspace) they pass. That is a flaky red that tells you
// nothing about the product. Pin the seam: no readable JSON ⇒ generic branch.
const MAC = { platform: "darwin", _readJson: () => null };

// ── Real fleet rows ────────────────────────────────────────────────────────
const R_GET_CMD =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c \"\nimport json\nd = json.load(open('data/kb-rules.json'))\nsrcs = d.get('sources', [])\nfor s in srcs:\n    u = s.get('url','')\"";
const R_GET_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 12, in <module>\n    u = s.get('url','); org = s.get('org') or s.get('publisher') or ''\n        ^^^^^\nAttributeError: 'str' object has no attribute 'get'\n[cmd] Command failed: cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c \"";

const R_KEYS_CMD = "python3 /Users/macmini1/YOY/Fay/workspace/projects/kb5_024_precheck.py";
const R_KEYS_ERR =
  'Traceback (most recent call last):\n  File "/Users/macmini1/YOY/Fay/workspace/projects/kb5_024_precheck.py", line 17, in <module>\n    print("FAQ_COUNT:", len(fl), "| sample keys:", list(fl[0].keys()) if fl else None)\n                                                       ^^^^^^^^^^\nAttributeError: \'str\' object has no attribute \'keys\'\n[cmd] Command failed: python3 /Users/macmini1/YOY/Fay/workspace/projects/kb5_024_precheck.py';

const R_INDEX_CMD =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c \"\nimport json\nd=json.load(open('data/kb-sources.json',encoding='utf-8'))\nfor s in d:\n    if 'ramp' in s['id']\"";
const R_INDEX_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 5, in <module>\n    if 'ramp' in s['id'] or 'olgr' in s['id']:\n                  ~^^^^^^\nTypeError: string indices must be integers, not 'str'\n[cmd] Command failed: cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c \"";

// A traceback with NO shape mismatch (row 2026-10-20: indexing past the end)
// — the generic hint is still the right one and must survive.
const R_INDEXERR_CMD = "python3 /tmp/pingpong.py";
const R_INDEXERR_ERR =
  'Traceback (most recent call last):\n  File "/tmp/pingpong.py", line 35, in <module>\n    for b in run(seq): counts[b]+=1\n  File "/tmp/pingpong.py", line 19, in run\n    new = [platform[2]]\n           ~~~~~~~~^^^\nIndexError: list index out of range\n[cmd] Command failed: python3 /tmp/pingpong.py';

// ── The identified bug ────────────────────────────────────────────────────

test("P3-50: 'str' has no attribute 'get' names the wrong shape assumption", () => {
  const h = hintsFor(R_GET_ERR, R_GET_CMD, MAC);
  assert.match(h, /ELEMENTS are strings/, "must say the elements are strings, not objects");
  assert.match(h, /\.get\(\)/, "must name the accessor that failed");
  assert.match(h, /Dump the shape ONCE/, "must force one shape dump instead of another guess");
  assert.match(h, /Do NOT send another probe/, "must stop the guess loop");
});

test("P3-50: it replaces the misleading 'write it to a file first' advice", () => {
  const h = hintsFor(R_GET_ERR, R_GET_CMD, MAC);
  assert.ok(
    !h.includes("write it to a file first"),
    "a script whose bug is its assumption must not be told to re-save itself",
  );
});

test("P3-50: 'str' has no attribute 'keys' reports .keys()", () => {
  const h = hintsFor(R_KEYS_ERR, R_KEYS_CMD, MAC);
  assert.match(h, /ELEMENTS are strings/);
  assert.match(h, /\.keys\(\)/);
});

test("P3-50: 'string indices must be integers' is the same class", () => {
  const h = hintsFor(R_INDEX_ERR, R_INDEX_CMD, MAC);
  assert.match(h, /ELEMENTS are strings/);
  assert.match(h, /indexing it by a string key fails/);
});

test("P3-50: a non-shape traceback gets no false claim (P3-65 names the file instead)", () => {
  const h = hintsFor(R_INDEXERR_ERR, R_INDEXERR_CMD, MAC);
  // [P3-65] superseded: a file-backed traceback must NOT be told to save a copy;
  // the deepest user frame (line 19, in run) is named instead.
  assert.match(h, /\/tmp\/pingpong\.py` is ALREADY a file/);
  assert.match(h, /reached line 19/);
  assert.ok(!h.includes("write it to a file first"), "a file-backed traceback must not be told to save a file");
  assert.ok(!h.includes("ELEMENTS are strings"), "must not invent a shape mismatch");
});

test("P3-50: success results are untouched", () => {
  const ok = { success: true, output: "fine" };
  assert.deepStrictEqual(attachShellHints(ok, R_GET_CMD, MAC), ok);
});

test("P3-50: a shape error also keeps the ENOENT/path advice if both appear", () => {
  // Real rows sometimes chain a cd into a missing dir — hints are additive.
  const err = R_GET_ERR + "\n/bin/bash: line 0: cd: /Users/macmini1/YOY/nope: No such file or directory";
  const h = hintsFor(err, R_GET_CMD, MAC);
  assert.match(h, /ELEMENTS are strings/);
  assert.match(h, /path does not exist/);
});
