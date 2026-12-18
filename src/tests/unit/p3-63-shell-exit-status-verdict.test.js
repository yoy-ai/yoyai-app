/**
 * P3-63 — a non-zero EXIT CODE is not a shape failure.
 *
 * The wrapper answers a command that ran with
 *   `Exit code N with no stderr. Last output:\n<real output>`
 * which is proof the shell parsed the command and executed at least one
 * statement. The shape hints fired anyway, telling agents that `;` is
 * "unreliable in this shell wrapper" and that an `&&` chain "hides which one
 * broke" — both false for these rows, and each false claim costs a turn
 * (the model re-sends correct shell split over more calls).
 *
 * Fleet evidence, 14h window (mini1 + mini2 + this box, 169 shell_exec
 * failures): 47 rows are this shape; 10 of them were told `;` was unreliable
 * by a `;` chain that had just printed every statement's output, 18 were told
 * the `&&` chain hid the failure when the chain was fine. Brian 13:55Z is the
 * canonical row:
 *   `ls ~/YOY/ 2>/dev/null; echo "---"; …; for d in …; do [ -d "$d/.git" ] && …; done`
 *   → 20 lines of directory listing, exit 1 (the last `[ -d ]` was false).
 *
 * The gate is one-directional: NO failure text (or a real parse-error
 * signature) keeps the historical hints exactly as they were.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };

// ── Real fleet rows ────────────────────────────────────────────────────────
const R_BRIAN_CMD =
  'ls ~/YOY/ 2>/dev/null; echo "---"; ls ~/YOY/Brian/workspace/missions/ 2>/dev/null | tail -5; echo "---"; for d in ~/YOY/deploy-main ~/YOY/yoy-ai ~/YOY/app; do [ -d "$d/.git" ] && echo "REPO: $d"; done';
const R_BRIAN_ERR =
  "Exit code 1 with no stderr. Last output:\nd-models\nskills\nsource\nstart-brian.sh\n---\ntest-instance-data\nuser_works\n---";

const R_CNI_CMD =
  'M=/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm; ls -la $M; echo "=== LEDGER ==="; for f in $M/*.json; do echo "--- $f ---"; head -100 "$f" 2>/dev/null; done';
const R_CNI_ERR =
  'Exit code 1 with no stderr. Last output:\n— 每個 unit 完成後必須 verify + commit + push 兩個 repo\n      "status": "pending",\n      "attempts": 0,\n      "counts": {';

const R_CHAIN_CMD =
  'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 scripts/kb_render.py 2>&1 | grep -c "OK" && ls site/compliance/topic/ | head -5';
const R_CHAIN_ERR = "Exit code 2 with no stderr. Last output:\n333\nservice-counter-height\nservices-clearance-25mm";

test("P3-63: 1. The false `;` claim must be gone when the output proves it ran ──────", () => {
  {
    const h = hintsFor(R_BRIAN_ERR, R_BRIAN_CMD);
    assert.ok(
      !/multi-statement lines are unreliable/.test(h),
      "a `;` chain that printed its statements must NOT be called unreliable:\n" + h,
    );
    assert.ok(/DID run|ran/.test(h), "the row must be explained as a normal exit code:\n" + h);
  }
});

test("P3-63: 2. `&&` evidence variant ───────────────────────────────────────────────", () => {
  {
    const h = hintsFor(R_CHAIN_ERR, R_CHAIN_CMD);
    assert.ok(
      !/hides which one broke/.test(h),
      "`hides which one broke` is a false accusation when the chain's output is right there:\n" + h,
    );
    assert.ok(/FIRST step/.test(h), "must name the real owner of the exit code:\n" + h);
  }
});

test("P3-63: 3. Single command, no shape at all — still needs the explanation ───────", () => {
  {
    const h = hintsFor(R_CNI_ERR, R_CNI_CMD);
    assert.ok(/DID run/.test(h), "a bare exit code still needs a plain reading:\n" + h);
    assert.ok(!/unreliable/.test(h), "no false claim on a working `;` chain:\n" + h);
  }
});

test("P3-63: 4. Real parse errors keep the old, correct advice ──────────────────────", () => {
  {
    const cmd = "cd /tmp; /usr/bin/does-not-exist-xyz; echo done";
    const err = "bash: /usr/bin/does-not-exist-xyz: command not found";
    const h = hintsFor(err, cmd);
    assert.ok(/unreliable/.test(h), "a genuine `;` parse failure must still be flagged:\n" + h);
  }
  {
    const cmd = "cat /tmp/a; cat /tmp/b";
    const err = "bash: syntax error near unexpected token `;'";
    const h = hintsFor(err, cmd);
    // [P3-106 2026-10-30] SUPERSEDED for this one class: a parse error means bash
    // executed NOTHING, so "`;` multi-statement lines are unreliable" was advice
    // about a transport that never ran. The hint now names the token and says so.
    // (No output evidence is added: `;` is still flagged below when the failure
    // text says nothing about parsing at all.)
    assert.ok(/never RAN/.test(h), "a parse error must say nothing ran:\n" + h);
    assert.ok(/`;`/.test(h), "and must name the token bash reported:\n" + h);
    assert.ok(!/multi-statement lines are unreliable/.test(h), "the shape claim is withdrawn:\n" + h);
  }
});

test("P3-63: 5. No failure text → historical behaviour, byte for byte ───────────────", () => {
  {
    const h = shellPreflightHints("ls ~/Desktop ; echo hi", MAC).join(" ");
    assert.ok(/multi-statement/.test(h), "no evidence means no change: " + h);
    const c = shellPreflightHints("cd /x && git pull && npm test", MAC).join(" ");
    assert.ok(/&&/.test(c), "no evidence means no change: " + c);
    assert.ok(/hides which one broke/.test(c), "legacy `&&` wording is preserved without evidence: " + c);
  }
});

test("P3-63: 6. Success is never touched ────────────────────────────────────────────", () => {
  {
    const ok = { success: true, output: "Exit code 1 with no stderr. Last output:\nx" };
    assert.deepStrictEqual(attachShellHints(ok, R_BRIAN_CMD, MAC), ok);
  }
});

test("P3-63: 7. `;` hint still fires when there is no output evidence at all ────────", () => {
  {
    const h = hintsFor("some opaque failure", "ls /a ; ls /b");
    assert.ok(/multi-statement/.test(h), "opaque failure keeps the shape hint: " + h);
  }
});
