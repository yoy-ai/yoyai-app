/**
 * P3-100 — "the container's ELEMENTS are strings" was a GUESS, and on the
 * fleet's biggest wrong-shape class it sent the model into a container that is
 * not a list at all.
 *
 * 19 rows over 3 days say `'str' object has no attribute 'get'`; 11 of them are
 * ONE agent (Fay, ame3) on ONE project, two days of turns re-trying accessors.
 * Measured on her own machine:
 *   data/kb-rules.json        → `sources` is the STRING "data/kb-sources.json"
 *   data/kb-queue.json        → a DICT (iterating it yields KEYS)
 *   _kb5_039_checklist.json   → `outputs` is a DICT
 *   calc-model-v3.json        → `conditions` is a DICT
 * In every one of those the loop variable is a str because of HOW the container
 * was iterated — dict → keys, path string → characters — never because the file
 * is "a list of strings". The runner already reads the file, so it can name the
 * value the failing `for` walks instead of guessing.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints } = require(SRC);

const { MAC, hintsFor } = require("../helpers/shell-hint-harness.js");

// ── The real files (shapes copied from Fay's ame3 project) ──────────────────
const KB_RULES = {
  schema: "kb-rules-v2",
  program: "shopfitter-kb-v5",
  updated_at: "2026-10-29T09:55:03.998017+11:00",
  sources: "data/kb-sources.json",
  rules: [
    { id: "r1", org: "NSW", text: "x" },
    { id: "r2", org: "VIC", text: "y" },
  ],
};
const KB_SOURCES = [
  { id: "s1", url: "https://a", org: "NSW", publisher: "p" },
  { id: "s2", url: "https://b", org: "VIC", publisher: "p" },
];
const KB_QUEUE = {
  program: "shopfitter-kb-v5",
  created_at: "2026-10-28T00:45:39",
  plan_file: "PLAN-KB-V5.md",
  topic_count: 75,
  venue_count: 12,
  rules: {},
};
const CHECKLIST = {
  cell: "KB5-039",
  title: "Checklist 產生器",
  generated_at: "2026-10-29T02:36:07+11:00",
  generator: "scripts/kb_checklist.py",
  outputs: { html: "site/assets/checklist.html", data: "site/assets/checklist-data.json" },
  gates: [],
};
const CALC_MODEL = {
  version: 3,
  conditions: { A: { label: "x", value: 1 }, B: { label: "y", value: 2 } },
};
const QC_REPORT = {
  generated_at: "2026-10-29T18:09:26",
  date: "2026-10-29 18:09",
  checks: [
    { severity: "critical", file: "a.html", line: 12 },
    { severity: "warn", file: "b.html", line: 30 },
  ],
  total_findings: 6,
  total_critical: 0,
  verdict: "CLEAN",
};

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-100-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof body === "string" ? body : JSON.stringify(body));
  }
  return dir;
}

const withDir = (s, dir) => s.replace(/\{DIR\}/g, dir);

const STR_GET_ERR = (line, ln = 12) =>
  `Traceback (most recent call last):\n  File "<string>", line ${ln}, in <module>\n    ${line}\n    ${"^".repeat(
    8,
  )}\nAttributeError: 'str' object has no attribute 'get'\n[cmd] Command failed: cd {DIR}/ame3 && python3 -c "`;

// ── Row 2/3/4 (2026-10-28 06:47, 09:39 ×2) — `sources` is a PATH STRING ─────
const RULES_CMD =
  "cd {DIR}/ame3 && python3 -c \"\nimport json\nd = json.load(open('data/kb-rules.json'))\nprint('top keys:', list(d.keys()))\nsrcs = d.get('sources', [])\nrules = d.get('rules', [])\nfor s in srcs:\n    u = s.get('url',''); org = s.get('org') or s.get('publisher') or ''\n    print(u, org)\"";
const RULES_LINE = "u = s.get('url',''); org = s.get('org') or s.get('publisher') or ''";

// ── Row 5 (10:13) — iterating the WHOLE file, which is a dict ───────────────
const QUEUE_CMD =
  "cd {DIR}/ame3 && python3 -c \"\nimport json\nq=json.load(open('data/kb-queue.json'))\ntodo=[c for c in q if c.get('status') not in ('done','blocked')]\nprint(len(todo))\"";
const QUEUE_LINE = "todo=[c for c in q if c.get('status') not in ('done','blocked')]";

// ── Row 9 (18:18) — `outputs` is a dict of paths, not a list of venues ─────
const CHECK_CMD =
  "cd {DIR}/ame3 && python3 -c \"\nimport json\ncl=json.load(open('data/_kb5_039_checklist.json'))\no=cl.get('outputs',[])\nfor x in o:\n    print('ITEM:',x.get('venue','?'),'|',x.get('title','')[:50])\"";
const CHECK_LINE = "print('ITEM:',x.get('venue','?'),'|',x.get('title','')[:50])";

// ── Row 1 (2026-10-27 14:03) — `d['conditions']` is a dict ─────────────────
const CALC_CMD =
  "cd {DIR}/ame3 && python3 - <<'PY'\nimport json\nd=json.load(open('data/calc-model-v3.json'))\nprint('=== CONDITIONS ===')\nfor c in d['conditions']:\n    print(f\"  {c.get('label')} = {c.get('value')}\")\nPY";
const CALC_LINE = "print(f\"  {c.get('label')} = {c.get('value')}\")";

const rulesFixture = () =>
  fixture({
    "ame3/data/kb-rules.json": KB_RULES,
    "ame3/data/kb-sources.json": KB_SOURCES,
  });

test.skipIf(process.platform === "win32")(
  "P3-100: a path-string `sources` is named as ONE string, not 'a list of strings'",
  () => {
    const dir = rulesFixture();
    const h = hintsFor(withDir(STR_GET_ERR(RULES_LINE), dir), withDir(RULES_CMD, dir));
    assert.match(h, /`d\.get\('sources'\)` in `data\/kb-rules\.json` is ONE string — a path to another file/);
    assert.match(h, /for s in srcs` walks that path one CHARACTER at a time/);
    assert.match(h, /the file it names is list\[2\]/, "must measure the file the path points at");
    assert.ok(!/this is a list of strings/.test(h), "the disproved guess must be gone");
    assert.ok(!h.includes("kb-sources.json"), "the path VALUE is never echoed — key names and types only");
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: the retry it teaches loads the named file instead of re-indexing the string",
  () => {
    const dir = rulesFixture();
    const h = hintsFor(withDir(STR_GET_ERR(RULES_LINE), dir), withDir(RULES_CMD, dir));
    assert.match(h, /json\.load\(open\(srcs\)\)/, "copy-pasteable: uses the variable the script already has");
    assert.match(h, /iterates? `sub`|iterate THAT/);
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: iterating a DICT of outputs is named as a dict (keys, not records)",
  () => {
    const dir = fixture({ "ame3/data/_kb5_039_checklist.json": CHECKLIST });
    const h = hintsFor(withDir(STR_GET_ERR(CHECK_LINE, 8), dir), withDir(CHECK_CMD, dir));
    assert.match(h, /`cl\.get\('outputs'\)` in `data\/_kb5_039_checklist\.json` is a DICT/);
    assert.match(h, /for x in o` yields its KEYS \(strings\)/);
    assert.match(h, /for x in o\.values\(\)/, "must teach the working iteration");
    assert.ok(!/this is a list of strings/.test(h));
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: `for c in q` over the whole dict file says KEYS, not 'elements are strings'",
  () => {
    const dir = fixture({ "ame3/data/kb-queue.json": KB_QUEUE });
    const h = hintsFor(withDir(STR_GET_ERR(QUEUE_LINE, 4), dir), withDir(QUEUE_CMD, dir));
    assert.match(h, /`q` in `data\/kb-queue\.json` is a DICT/);
    assert.match(h, /for c in q` yields its KEYS/);
    assert.match(h, /topic_count: int/, "measured shape still rides along");
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: a dict reached by subscript (`d['conditions']`) is resolved too",
  () => {
    const dir = fixture({ "ame3/data/calc-model-v3.json": CALC_MODEL });
    const h = hintsFor(withDir(STR_GET_ERR(CALC_LINE, 5), dir), withDir(CALC_CMD, dir));
    assert.match(h, /`d\.get\('conditions'\)` in `data\/calc-model-v3\.json` is a DICT/);
    assert.match(h, /for c in d\['conditions'\]` yields its KEYS/);
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: a 300 KB data file is still measured (the old 256 KB cap hid it)",
  () => {
    const dir = fixture({
      "ame3/data/kb-rules.json": { ...KB_RULES, pad: "x".repeat(300000) },
      "ame3/data/kb-sources.json": KB_SOURCES,
    });
    const h = hintsFor(withDir(STR_GET_ERR(RULES_LINE), dir), withDir(RULES_CMD, dir));
    assert.match(
      h,
      /is ONE string — a path to another file/,
      "fay's rules file is 818 KB — a cap below it hides the evidence",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: a list of OBJECTS is not claimed (the str came from elsewhere)",
  () => {
    const dir = fixture({ "ame3/data/kb-qc-report.json": QC_REPORT });
    const cmd =
      "cd {DIR}/ame3 && python3 - <<'EOF'\nimport json\nr=json.load(open('data/kb-qc-report.json'))\nfor f in r['checks']:\n    print('|'.join([str(f.get(k,'')) for k in ('severity','file')]))\nEOF";
    const line = "print('|'.join([str(f.get(k,'')) for k in ('severity','file')]))";
    const h = hintsFor(withDir(STR_GET_ERR(line, 5), dir), withDir(cmd, dir));
    assert.ok(!/is a DICT/.test(h), "no dict claim for a list of objects");
    assert.ok(!/is ONE string/.test(h));
    assert.match(h, /MEASURED/, "the measured shape still helps");
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: an empty list is named as empty (the element came from elsewhere)",
  () => {
    const dir = fixture({ "ame3/data/kb-rules.json": { sources: [], rules: [] } });
    const h = hintsFor(withDir(STR_GET_ERR(RULES_LINE), dir), withDir(RULES_CMD, dir));
    assert.match(h, /`d\.get\('sources'\)` in `data\/kb-rules\.json` is an EMPTY list/);
  },
);

test.skipIf(process.platform === "win32")(
  "P3-100: nothing readable ⇒ nothing claimed (generic text byte-for-byte)",
  () => {
    const dir = fixture({});
    const h = hintsFor(withDir(STR_GET_ERR(RULES_LINE), dir), withDir(RULES_CMD, dir));
    assert.ok(!/is a DICT|is ONE string|is an EMPTY list/.test(h));
    assert.match(h, /this is a list of strings, or a dict whose values are strings/);
  },
);

test.skipIf(process.platform === "win32")("P3-100: a failure with no loop gets no iteration claim", () => {
  const dir = rulesFixture();
  const line = "print(d['sources'][0].get('url'))";
  const h = hintsFor(withDir(STR_GET_ERR(line, 4), dir), withDir(RULES_CMD, dir));
  assert.ok(!/walks that path one CHARACTER/.test(h));
  assert.ok(!/is a DICT —/.test(h));
});

test.skipIf(process.platform === "win32")("P3-100: success results stay untouched", () => {
  const dir = rulesFixture();
  const res = attachShellHints({ success: true, output: "ok" }, withDir(RULES_CMD, dir), MAC);
  assert.strictEqual(res.output, "ok");
  assert.strictEqual(res.hint, undefined);
});
