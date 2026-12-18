/**
 * P3-80 — the shape hint told the agent to dump the shape, but made it guess
 * WHICH file was in front of it.
 *
 * 13.5h fleet audit (2026-10-29 18:00, 223 rows / 6 agents): 8 rows are a
 * wrong-shape accessor, and 5 of them are ONE agent (Fay, ame3) re-reading ONE
 * file with a new accessor every turn. `data/kb-qc-report.json` is a dict whose
 * `checks` is a LIST of objects:
 *   02:59:22  r.get('checks',{}).keys()   → 'list' object has no attribute 'keys'
 *   02:59:44  [f.get(k) for f in …]        → 'str' object has no attribute 'get'
 *   03:14:16  same body again inside a heredoc
 * P3-50/P3-56 shipped a probe with a literal 'FILE' placeholder — so the one
 * probe that ends the loop still depended on the model filling in a path it had
 * already written in its own command. The runner has the path AND the file:
 * measure the shape, name it, and make the probe copy-pasteable.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, measuredJsonShape } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };

// ── Real fleet rows (Fay / ame3, 2026-10-29) ────────────────────────────────
const AME3 = "cd {DIR}/ame3 && ";
// The real bodies: both name the file with `json.load(open('…'))` — the path
// the runner can now read instead of asking the model to re-guess it.
const FAY_LIST_KEYS_CMD =
  "cd {DIR}/ame3 && python3 -c \"\\nimport json\\nr=json.load(open('data/kb-qc-report.json'))\\nprint('total:',r.get('total_findings'))\\nprint('checks keys:',list(r.get('checks',{}).keys()))\"";
const FAY_HEREDOC_CMD =
  "cd {DIR}/ame3 && python3 - <<'EOF'\\nimport json\\nr=json.load(open('data/kb-qc-report.json'))\\nout=['GEN '+str(r.get('generated_at'))]\\nfor f in r['checks']:\\n    out.append('|'.join([str(f.get(k,'')) for k in ('severity','file')]))\\nprint('\\n'.join(out))\\nEOF";
const FAY_LIST_KEYS_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 5, in <module>\n    print('checks keys:',list(r.get('checks',{}).keys()))\n                              ^^^^^^^^^^^^^^^^^^^^^^^\nAttributeError: 'list' object has no attribute 'keys'\n[cmd] Command failed: cd {DIR}/ame3 && python3 -c \"";
const FAY_STR_GET_ERR =
  "Traceback (most recent call last):\n  File \"<stdin>\", line 8, in <module>\n  File \"<stdin>\", line 8, in <genexpr>\nAttributeError: 'str' object has no attribute 'get'\n[cmd] Command failed: cd {DIR}/ame3 && python3 - <<'EOF'";

// The real file's shape: dict whose `checks` is a LIST of objects.
const REPORT = {
  generated_at: "2026-10-29T02:00:00Z",
  total_findings: 12,
  total_critical: 3,
  checks: [
    { severity: "critical", file: "a.html", line: 12, match: "x", snippet: "…", detail: "…" },
    { severity: "warn", file: "b.html", line: 30, match: "y", snippet: "…", detail: "…" },
  ],
};

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-80-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof body === "string" ? body : JSON.stringify(body));
  }
  return dir;
}

const withDir = (s, dir) => s.replace(/\{DIR\}/g, dir);

test.skipIf(process.platform === "win32")("P3-80: measures the real file and names `checks` as a LIST", () => {
  const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
  const h = hintsFor(withDir(FAY_LIST_KEYS_ERR, dir), withDir(FAY_LIST_KEYS_CMD, dir));
  assert.match(h, /MEASURED, not guessed/, "must say the shape was measured, not guessed");
  assert.match(h, /data\/kb-qc-report\.json/, "must name the file the command was reading");
  assert.match(h, /checks: list\[2\] of \{[^}]*severity: str/, "must report checks as a list of objects");
  assert.match(h, /total_findings: int/, "must report the scalar types too");
});

test.skipIf(process.platform === "win32")(
  "P3-80: a list is indexed by integers — says it, so .keys()/.get() stops",
  () => {
    const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
    const h = hintsFor(withDir(FAY_LIST_KEYS_ERR, dir), withDir(FAY_LIST_KEYS_CMD, dir));
    assert.match(h, /a `list\[N\]` is indexed by INTEGERS and has no `\.get\(\)`\/`\.keys\(\)`/);
  },
);

test.skipIf(process.platform === "win32")("P3-80: the probe command carries the real path, not a 'FILE' slot", () => {
  const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
  const h = hintsFor(withDir(FAY_STR_GET_ERR, dir), withDir(FAY_HEREDOC_CMD, dir));
  assert.ok(h.includes("open('data/kb-qc-report.json')"), "probe must be copy-pasteable");
  assert.ok(!h.includes("open('FILE')"), "no placeholder once the path is known");
});

test.skipIf(process.platform === "win32")(
  "P3-80: the heredoc row (real fleet text) gets the same measured shape",
  () => {
    const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
    const h = hintsFor(withDir(FAY_STR_GET_ERR, dir), withDir(FAY_HEREDOC_CMD, dir));
    assert.match(h, /MEASURED/);
    assert.match(h, /checks: list\[2\]/);
    // P3-56's teaching must survive — the measured line is additive.
    assert.match(h, /a path to another file/);
  },
);

test.skipIf(process.platform === "win32")("P3-80: absolute path in the command is read directly (no cd needed)", () => {
  const dir = fixture({ "report.json": REPORT });
  const abs = path.join(dir, "report.json");
  const err = "AttributeError: 'list' object has no attribute 'keys'";
  const h = hintsFor(err, `python3 -c "import json;d=json.load(open('${abs}'))"`);
  assert.match(h, /MEASURED/);
  assert.ok(h.includes(abs), "names the absolute path");
});

test.skipIf(process.platform === "win32")(
  "P3-80: no file on disk ⇒ no claim, honest generic text kept byte-for-byte",
  () => {
    const dir = fixture({});
    const h = hintsFor(withDir(FAY_LIST_KEYS_ERR, dir), withDir(FAY_LIST_KEYS_CMD, dir));
    assert.ok(!/MEASURED/.test(h), "an absent file is not evidence of any shape");
    assert.ok(h.includes("open('FILE')"), "placeholder stays when the shape is genuinely unknown");
    assert.match(h, /the data shape assumption is wrong/);
  },
);

test.skipIf(process.platform === "win32")("P3-80: a .json that is not JSON (HTML error page) is not described", () => {
  const dir = fixture({ "ame3/data/kb-qc-report.json": "<!DOCTYPE html><html></html>" });
  const h = hintsFor(withDir(FAY_LIST_KEYS_ERR, dir), withDir(FAY_LIST_KEYS_CMD, dir));
  assert.ok(!/MEASURED/.test(h));
});

test.skipIf(process.platform === "win32")("P3-80: an oversized file is not read into the hint", () => {
  // [P3-100] the cap moved 256 KB → 4 MB (fay's 818 KB rules file was being
  // skipped), so the "oversized" fixture has to be genuinely oversized.
  const big = `{"checks":[${Array.from({ length: 1400000 }, () => '"x"').join(",")}]}`;
  const dir = fixture({ "ame3/data/kb-qc-report.json": big });
  const h = hintsFor(withDir(FAY_LIST_KEYS_ERR, dir), withDir(FAY_LIST_KEYS_CMD, dir));
  assert.ok(!/MEASURED/.test(h), "size cap must hold (file is ~4.2MB, cap is 4MB)");
});

test.skipIf(process.platform === "win32")(
  "P3-80: a non-shape failure never measures anything (gate is the type error)",
  () => {
    const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
    const err =
      "Traceback (most recent call last):\n  File \"<string>\", line 3, in <module>\nKeyError: 'checks'\n[cmd] Command failed";
    const h = hintsFor(err, withDir(FAY_LIST_KEYS_CMD, dir));
    assert.ok(!/MEASURED/.test(h), "measured shape is shape-error-only");
  },
);

test.skipIf(process.platform === "win32")("P3-80: success results are untouched (no hints, no fs read)", () => {
  const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
  const res = attachShellHints({ success: true, output: "ok" }, withDir(FAY_LIST_KEYS_CMD, dir), MAC);
  assert.strictEqual(res.output, "ok");
  assert.strictEqual(res.hint, undefined);
});

test.skipIf(process.platform === "win32")("P3-80: measuredJsonShape is exposed for the e2e probe", () => {
  const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
  const got = measuredJsonShape(withDir(FAY_LIST_KEYS_CMD, dir));
  assert.ok(got);
  assert.strictEqual(got.used, "data/kb-qc-report.json");
  assert.match(got.shape, /checks: list\[2\]/);
});

test.skipIf(process.platform === "win32")(
  "P3-80: the measurement overrides P3-50's 'list of strings' over-claim",
  () => {
    const dir = fixture({ "ame3/data/kb-qc-report.json": REPORT });
    const h = hintsFor(withDir(FAY_STR_GET_ERR, dir), withDir(FAY_HEREDOC_CMD, dir));
    // The file is a dict whose `checks` is a list of OBJECTS — saying "this is a
    // list of strings" while printing that shape would contradict ourselves.
    assert.ok(!/this is a list of strings/.test(h), "must not claim a shape the measurement just disproved");
    assert.match(h, /NOT a list of strings/, "name the wrong guess explicitly");
    assert.match(h, /yields its KEYS \(strings\) — use `d\.items\(\)`/, "teach the iteration bug");
  },
);
