/**
 * P3-96 — a failed `assert` is a MEASUREMENT, not a broken assert line.
 *
 * `AssertionError` is the loudest Python class in the fleet: 51 rows across 6
 * agents in the mirrored failure-logs (HugoDay 37, Fay 7, Brian 3, Eric 2,
 * GraceRoy 2); 11 of them fall inside the 2026-10-29 08:15→22:15Z window.
 * Every one of those rows was handed "Fix that line (and the values it was
 * given)" — a sentence that points at the ASSERT, i.e. teaches the cheapest
 * compliant move: edit the expected number until it is green.
 *
 * Real rows (byte-accurate, HugoDay, macmini1 100.97.44.47):
 *   2026-10-29T10:10:37.920Z  c438-knife.py:23  AssertionError: G1 FAIL:
 *     'if (deepThinking) {' count=2 (expect 1)   ← re-run 3 min later, same 2
 *   2026-10-29T11:19:53→11:20:56Z  c442-repin-r74.py: A2 → A4 → P1 → A3
 *     (five expectation edits in one minute, one per turn)
 *
 * The hint must (a) say the check did its job and the numbers measure the
 * TARGET, (b) name the three legal moves, (c) forbid loosening/deleting/
 * wrapping the guard, (d) stay silent on any other exception class.
 */

const assert = require("node:assert");
const path = require("path");

const { shellHint } = require(path.join(__dirname, "..", "..", "runtime", "shell-hints.js"));
const PREFLIGHT = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints } = require(PREFLIGHT);

// ── Real fleet rows ────────────────────────────────────────────────────────
const C438_CMD = "python3 /Users/macmini1/YOY/HugoDay/AME/c438-knife.py";
const C438_ERR =
  "Traceback (most recent call last):\n  File \"/Users/macmini1/YOY/HugoDay/AME/c438-knife.py\", line 23, in <module>\n    assert n_if == 1, f\"G1 FAIL: 'if (deepThinking) {{' count={n_if} (expect 1)\"\n           ^^^^^^^^^\nAssertionError: G1 FAIL: 'if (deepThinking) {' count=2 (expect 1)\n[cmd] Command failed: python3 /Users/macmini1/YOY/HugoDay/AME/c438-knife.py";

// Same class, inline body named by <stdin> (Eric OSWorld probe rows are this shape)
const STDIN_ASSERT_ERR =
  'Traceback (most recent call last):\n  File "<stdin>", line 74, in <module>\nAssertionError: P3 anchor fail: 0';

// A DIFFERENT exception from the same audit window — must stay untouched.
const KEYERROR_ERR =
  'Traceback (most recent call last):\n  File "<string>", line 4, in <module>\n    for p in d[:5]: print(p.get(\'id\'), \'|\', p.get(\'name\'))\n             ~^^^^\nKeyError: slice(None, 5, None)\n[cmd] Command failed: PAT="sbp_x"; curl -s -o /tmp/pat_check.json "https://api.supabase.com/v1/projects?apikey=$PAT" && python3 -c "…"';

function hintsFor(error, command) {
  const out = attachShellHints({ success: false, error }, command, { platform: "darwin" });
  return out.error || out.output || "";
}

// ── 1. the class hint ──────────────────────────────────────────────────────

test("P3-96: a file-backed AssertionError is named as a check firing, not as a bad line", () => {
  const h = shellHint(C438_ERR, "");
  assert.ok(h, "must return a hint");
  assert.match(h, /YOUR OWN check firing/);
  assert.match(h, /MEASURE the target/, "must say the numbers measure the target");
  assert.ok(h.includes("c438-knife.py:23"), "must keep the frame the traceback proves");
  assert.match(h, /count=2 \(expect 1\)/, "must quote the measured value");
  // the three legal moves
  assert.match(h, /fix the source/);
  assert.match(h, /fix the expression that produced the count/);
  assert.match(h, /re-pin it DELIBERATELY/);
  // and the forbidden ones
  assert.match(h, /NOT a fix/);
  assert.match(h, /deleting the assert/);
  assert.match(h, /try\/except/);
  assert.match(h, /guard into decoration/);
  // the old, actively misleading tail must be gone for this class
  assert.ok(
    !/Fix that line \(and the values it was given\)/.test(h),
    "must not tell the model to fix the assert line itself",
  );
});

test("P3-96: a bare AssertionError (no message) still gets the lesson", () => {
  const h = shellHint(STDIN_ASSERT_ERR, "");
  assert.ok(h, "must return a hint");
  assert.match(h, /YOUR OWN check firing/);
  assert.ok(h.includes("P3 anchor fail: 0"), "must quote the measured message");
});

// ── 2. the preflight layer must not contradict it ──────────────────────────

test("P3-96: the file-traceback preflight text points at the target, not the assert", () => {
  const out = hintsFor(C438_ERR, C438_CMD);
  assert.match(out, /is ALREADY a file/);
  assert.match(out, /never the expected number in the assert/);
  assert.ok(!/input value or the assert/.test(out), "the old 'or the assert' invitation must be gone");
});

test("P3-96: the preflight text for a non-assert exception is unchanged", () => {
  const out = hintsFor(
    'Traceback (most recent call last):\n  File "/Users/macmini1/YOY/GraceRoy/ledger_update.py", line 18, in <module>\n    d["units"][k]["status"] = "done"\nKeyError: \'unit_id\'\n[cmd] Command failed: python3 /Users/macmini1/YOY/GraceRoy/ledger_update.py',
    "python3 /Users/macmini1/YOY/GraceRoy/ledger_update.py",
  );
  assert.match(out, /the value it was given/);
  assert.ok(!/never the expected number in the assert/.test(out));
});

// ── 3. gated: other exceptions keep the generic traceback hint ─────────────

test("P3-96: a KeyError keeps the generic traceback hint (no assertion lesson)", () => {
  const h = shellHint(KEYERROR_ERR, "");
  assert.ok(h, "generic traceback hint still fires");
  assert.ok(!/YOUR OWN check firing/.test(h), "must not claim a check fired");
  assert.match(h, /KeyError: slice\(None, 5, None\)/);
});

test("P3-96: no traceback at all → no hint from this path", () => {
  assert.strictEqual(shellHint("", ""), null);
  assert.strictEqual(shellHint("command not found: foo", ""), null);
});
