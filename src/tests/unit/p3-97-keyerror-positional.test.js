/**
 * P3-97 — `KeyError` carrying a POSITION proves the container is a dict.
 *
 * Python semantics (measured on this box, not assumed):
 *   `{'a':1}[:5]`  → KeyError: slice(None, 5, None)   (the slice IS the key)
 *   `{'a':1}[0]`   → KeyError: 0
 *   `[1][5]`       → IndexError ('list index out of range')
 *   `[1]['a']`     → TypeError ("list indices must be integers or slices, not str")
 * So a subscript that fails with `KeyError` whose key is a slice/integer can only
 * mean the value is an OBJECT being used as an ARRAY — no index will ever work.
 * Before this fix the class got the generic tail "Fix that line (and the values
 * it was given)", which invites the next position, or the next accessor, one
 * white turn at a time.
 *
 * Real fleet rows (mirrored failure-logs, 6 agents):
 *   2026-10-29T11:23:52.622Z Brian  curl the Supabase API to /tmp/pat_check.json,
 *     then `for p in d[:5]: print(p.get('id'), …)` → KeyError: slice(None, 5, None)
 *     (the body was an object — an auth/help envelope — not a list of projects)
 *   2026-10-28T18:18:39.393Z Fay  `for i,x in enumerate(o[:4])` → slice(None, 4, None)
 *   2026-10-28T16:50:30.247Z Fay  `print(json.dumps(s[0])[:800])` → KeyError: 0
 */

const assert = require("node:assert");
const path = require("path");

const { shellHint } = require(path.join(__dirname, "..", "..", "runtime", "shell-hints.js"));

// ── Real fleet rows, byte-accurate ─────────────────────────────────────────
const BRIAN_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 4, in <module>\n    for p in d[:5]: print(p.get('id'), '|', p.get('name'), '|', p.get('status'), '|', p.get('region'))\n             ~^^^^\nKeyError: slice(None, 5, None)\n[cmd] Command failed: PAT=\"sbp_x\"; curl -s -o /tmp/pat_check.json \"https://api.supabase.com/v1/projects?apikey=$PAT\" && python3 -c \"…\"";

const FAY_SLICE_ERR =
  "Traceback (most recent call last):\n  File \"<string>\", line 6, in <module>\n    for i,x in enumerate(o[:4]):\n                         ~^^^^\nKeyError: slice(None, 4, None)\n[cmd] Command failed: python3 -c \"import json;cl=json.load(open('data/_kb5_039_checklist.json'));o=cl['outputs']…\"";

const FAY_INT_ERR =
  'Traceback (most recent call last):\n  File "<string>", line 4, in <module>\n    print(json.dumps(s[0],indent=1)[:800])\n                      ~^^^\nKeyError: 0\n[cmd] Command failed: python3 -c "import json;s=json.load(open(\'data/kb-rules.json\'))…"';

// Same class inside a heredoc (body travels on stdin, frame is `<stdin>`)
const STDIN_SLICE_ERR =
  "Traceback (most recent call last):\n  File \"<stdin>\", line 10, in <module>\nKeyError: 0\n[cmd] Command failed: cd … && python3 - <<'EOF'";

// ── Negative controls: a NAMED key is a different story ────────────────────
const KEYERROR_NAMED =
  'Traceback (most recent call last):\n  File "/Users/andyliteco.com.au/YOY/GraceRoy/ledger_update.py", line 18, in <module>\n    d["units"][k]["status"] = "done"\nKeyError: \'unit_id\'\n[cmd] Command failed: python3 …/ledger_update.py';

const KEYERROR_DATA =
  'Traceback (most recent call last):\n  File "/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/p6c_gql_write_2059.py", line 32, in <module>\n    print(json.dumps(res["data"]["metafieldsSet"], ensure_ascii=False, indent=1))\n                      ~~~^^^^^^^^\nKeyError: \'data\'\n[cmd] Command failed: python3 …/p6c_gql_write_2059.py';

const INDEX_ERROR =
  'Traceback (most recent call last):\n  File "<string>", line 3, in <module>\n    print(xs[9])\nIndexError: list index out of range\n[cmd] Command failed: python3 -c "…"';

const LIST_STR_INDEX =
  'Traceback (most recent call last):\n  File "<string>", line 3, in <module>\n    print(xs[\'id\'])\nTypeError: list indices must be integers or slices, not str\n[cmd] Command failed: python3 -c "…"';

const ASSERT_ERR =
  'Traceback (most recent call last):\n  File "/Users/macmini1/YOY/HugoDay/AME/c438-knife.py", line 23, in <module>\nAssertionError: G1 FAIL: count=2 (expect 1)\n[cmd] Command failed: python3 c438-knife.py';

function isDictLesson(h) {
  return /JSON OBJECT where the code expects an ARRAY/.test(h);
}

// ── 1. the positive class ──────────────────────────────────────────────────

test("P3-97: a slice used as a dict key is named as 'object, not array'", () => {
  const h = shellHint(BRIAN_ERR, "");
  assert.ok(h, "must return a hint");
  assert.ok(isDictLesson(h), "must say the value is an object used as an array");
  assert.match(h, /KeyError: slice\(None, 5, None\)/, "must quote the real key");
  assert.match(h, /<string>:4/, "must keep the frame the traceback proves");
  assert.match(h, /can NEVER work/, "must close the 'try another index' loop");
  assert.match(h, /message`\/`error`\/`errors`/, "must name the failure envelope");
  assert.match(h, /fix the request/, "must point at the request, not the accessor");
  assert.match(h, /d\.values\(\)|d\.items\(\)/, "must give the dict-shaped alternative");
  assert.ok(
    !/Fix that line \(and the values it was given\)/.test(h),
    "the generic tail invites another index — it must be gone for this class",
  );
});

test("P3-97: every real row shape gets the same diagnosis (slice 4, KeyError 0, stdin)", () => {
  for (const err of [FAY_SLICE_ERR, FAY_INT_ERR, STDIN_SLICE_ERR]) {
    const h = shellHint(err, "");
    assert.ok(h, `must return a hint for ${err.split("\n").pop()}`);
    assert.ok(isDictLesson(h), "must say the value is an object used as an array");
    assert.ok(!/Fix that line \(and the values it was given\)/.test(h), "no generic tail on this class");
  }
});

test("P3-97: the quote in the probe is copy-pasteable, not a placeholder dump", () => {
  const h = shellHint(BRIAN_ERR, "");
  assert.ok(
    h.includes("print(list(d)[:12] if isinstance(d,dict) else repr(d)[:800])"),
    "probe must print keys for a dict and repr for anything else",
  );
});

// ── 2. negatives: named keys and other exception classes ───────────────────

test("P3-97: a NAMED KeyError keeps the generic traceback hint", () => {
  for (const err of [KEYERROR_NAMED, KEYERROR_DATA]) {
    const h = shellHint(err, "");
    assert.ok(h, "generic traceback hint still fires");
    assert.ok(!isDictLesson(h), "a string key is a normal dict miss, not a shape error");
    assert.match(h, /Fix that line \(and the values it was given\)/);
  }
});

test("P3-97: IndexError / list-index TypeError are not claimed as dicts", () => {
  for (const err of [INDEX_ERROR, LIST_STR_INDEX]) {
    const h = shellHint(err, "");
    assert.ok(!h || !isDictLesson(h), `${err.split("\n").pop()} must not get the dict lesson`);
  }
  const li = shellHint(LIST_STR_INDEX, "");
  assert.ok(li?.includes("TypeError"), "the generic hint still names the real exception");
});

test("P3-97: AssertionError still wins (P3-96 branch is checked first)", () => {
  const h = shellHint(ASSERT_ERR, "");
  assert.match(h, /YOUR OWN check firing/);
  assert.ok(!isDictLesson(h), "must not bleed into the assert lesson");
});

test("P3-97: no traceback → no hint from this path", () => {
  assert.strictEqual(shellHint("", ""), null);
  assert.strictEqual(shellHint("KeyError: 0", ""), null, "needs a traceback to be a Python failure");
});
