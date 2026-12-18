/**
 * P3-58 — the diagnosis was deleted before the agent could read it.
 *
 * 14h fleet audit (2026-10-29 08:00), 1000 failure rows:
 *   `shell_exec | script-error` is the single biggest class (45 rows) and
 *   **41 of the 182 traceback failures arrived with NO exception line at all** —
 *   only `File "<string>", line 3` plus frames inside `json/__init__.py` or
 *   `urllib/request.py`. The agent cannot see `JSONDecodeError`, `KeyError` or
 *   `HTTPError 401`, so its only remaining move is another guess.
 *
 * Cause: `file-ops-tools.js` did `_realErr.substring(0, 500)`. Python prints the
 * exception on the LAST line, so a HEAD cut deletes exactly the part that names
 * the failure. P1-10 already chose the TAIL for the empty-stderr path
 * (`_outData.slice(-500)`); the non-empty path never got the same treatment.
 *
 * Fix: `_clampDiag()` keeps head AND tail, elides the middle (stdlib plumbing),
 * says how much it elided, and spills the full text to a file when it is long.
 * Inputs already inside the budget are returned byte-identical, so no existing
 * behaviour or hint that keys on short stderr changes.
 */

const assert = require("node:assert");
const os = require("node:os");
const path = require("path");
const fs = require("node:fs");

const SRC = path.join(__dirname, "..", "..", "tool-handlers", "shell-run-command.js");
const { _clampDiag } = require(SRC);

// ── real fleet bytes (GraceRoy 2026-10-28T11:39:27Z, trimmed) ──────────────
// curl -s http://localhost:9222/json 2>/dev/null | python3 -c "…json.load(sys.stdin)…"
const FLEET_TRACEBACK = [
  "Traceback (most recent call last):",
  '  File "<string>", line 3, in <module>',
  "    tabs = json.load(sys.stdin)",
  '  File "/opt/homebrew/Cellar/python@3.15/3.15.0_1/Frameworks/Python.framework/Versions/3.15/lib/python3.15/json/__init__.py", line 306, in load',
  "    return loads(fp.read(),",
  "        cls=cls, object_hook=object_hook,",
  "        parse_float=parse_float, parse_int=parse_int,",
  "        parse_constant=parse_constant, object_pairs_hook=object_pairs_hook,",
  "        array_hook=array_hook, **kw)",
  '  File "/opt/homebrew/Cellar/python@3.15/3.15.0_1/Frameworks/Python.framework/Versions/3.15/lib/python3.15/json/__init__.py", line 352, in loads',
  "    return _default_decoder.decode(s)",
  "           ~~~~~~~~~~~~~~~~~~~~~~~^^^",
  '  File "/opt/homebrew/Cellar/python@3.15/3.15.0_1/Frameworks/Python.framework/Versions/3.15/lib/python3.15/json/decoder.py", line 345, in decode',
  "    obj, end = self.raw_decode(s, idx=_w(s, 0).end())",
  "               ~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^",
  '  File "/opt/homebrew/Cellar/python@3.15/3.15.0_1/Frameworks/Python.framework/Versions/3.15/lib/python3.15/json/decoder.py", line 363, in raw_decode',
  '    raise JSONDecodeError("Expecting value", s, err.value) from None',
  "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)",
].join("\n");

const EXC_LINE = "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)";

test("P3-58 negative control: the OLD head-only clamp DID lose the exception line", () => {
  // Proves the bug is real and that this test would catch a revert.
  const old = FLEET_TRACEBACK.substring(0, 500);
  assert.ok(
    !old.includes("JSONDecodeError:"),
    "fixture must be long enough that head-only truncation loses the exception",
  );
});

test("P3-58: the exception line survives the clamp", () => {
  const out = _clampDiag(FLEET_TRACEBACK);
  assert.ok(out.includes(EXC_LINE), "the line that names the failure must survive");
});

test("P3-58: the entry frame survives too — head AND tail, not tail-only", () => {
  const out = _clampDiag(FLEET_TRACEBACK);
  assert.ok(out.includes('File "<string>", line 3'), "the script's own first frame must survive");
  assert.ok(out.includes("tabs = json.load(sys.stdin)"), "the offending source line must survive");
});

test("P3-58: the elision is declared, not silent", () => {
  const out = _clampDiag(FLEET_TRACEBACK);
  assert.match(out, /chars elided/, "must say how much was dropped");
  assert.match(out, /kept the END/, "must say WHY the end is the end that was kept");
  assert.ok(out.length < FLEET_TRACEBACK.length, "clamping must actually clamp");
});

test("P3-58: text inside the budget is returned byte-identical", () => {
  const short = "Traceback (most recent call last):\n  File \"<string>\", line 3\nKeyError: 'themes'";
  assert.strictEqual(_clampDiag(short), short, "short stderr must be untouched");
  const empty = "";
  assert.strictEqual(_clampDiag(empty), empty);
  assert.strictEqual(_clampDiag(undefined), "");
});

test("P3-58: the error line is the LAST line, so it cannot be the part cut off", () => {
  // Worst case for a tail budget: a very long final message.
  const long = "Traceback (most recent call last):\n" + "x".repeat(400) + "\nHTTPError: 401 Unauthorized";
  const out = _clampDiag(long);
  assert.ok(out.includes("HTTPError: 401 Unauthorized"), "must still name the failure");
  assert.ok(out.length <= 600, "must stay near the original token budget");
});

test("P3-58: long diagnostics spill the full text instead of losing the middle", () => {
  const big = "Traceback (most recent call last):\n" + "frame\n".repeat(600) + EXC_LINE;
  const out = _clampDiag(big);
  assert.ok(out.includes(EXC_LINE));
  const m = /full text: `([^`]+\.txt)`/.exec(out);
  assert.ok(m, "long stderr must name a spill file");
  const body = fs.readFileSync(m[1], "utf8");
  assert.strictEqual(body.length, big.length, "spill must contain the WHOLE text");
  assert.ok(body.includes(EXC_LINE));
  try {
    fs.unlinkSync(m[1]);
  } catch (_) {
    /* temp cleanup only */
  }
  assert.ok(m[1].startsWith(os.homedir()), "spill must live under the workspace/home tree");
});
