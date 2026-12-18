/**
 * P3-79 — "hides which one broke" is false once the stderr line NAMES it.
 *
 * P3-63 taught the shape hints to stand down when the wrapper answers with
 * `Exit code N with no stderr. Last output:` (proof the command ran). That gate
 * misses the OTHER honest shape: real stderr came back, so the wrapper prints
 * `<stderr>\n[cmd] Command failed: <cmd>` and the failing step is spelled out
 * in the first line. The `&&` / `;` hints still fired there and claimed the
 * chain "hides which one broke", then told the model to split the call.
 *
 * Fleet evidence (all rows, 4 agents, three days of logs):
 *   26 of the 42 rows that received the `&&` hint are this shape. Splitting the
 *   call is not just useless, it breaks the work: the failing step is usually a
 *   missing file or a `cd` target, and the `cd` lives in the same chain.
 *   - David 2026-10-29T00:23:02Z
 *       `cd ~/YOY/deploy-main && wc -l runtime/path-suggest.js && grep -n …`
 *       → `wc: runtime/path-suggest.js: open: No such file or directory`
 *     The real answer (the file does not exist) was already in the text; the
 *     `&&` line pushed a rewrite of correct shell instead.
 *   - David 2026-10-29T03:48:07Z `cd …/projects/source 2>/dev/null && pwd && git rev-parse …`
 *       → `fatal: not a git repository (or any of the parent directories): .git`
 *     git named the failing step; splitting cannot create a repo.
 *   - David 2026-10-29T03:47:49Z, the `;` variant of the same mistake:
 *       `… && ls -t evidence/ | head -10; echo "=== git ==="; cd … && git log -5`
 *       → `fatal: not a git repository …`, yet told "`;` multi-statement lines
 *       are unreliable in this shell wrapper".
 *   3 more rows are TIMEOUTS (`Command timed out after 120 seconds`) that
 *   received both shape hints while the chain had plainly run (`LAN22-CLOSED`
 *   was printed) — a hung `nc -z` probe is not a quoting problem.
 *
 * Direction of the change is one-way (same rule as P3-40/P3-43/P3-63): with no
 * failure text, or with a real parse-error signature, the historical hints stay
 * byte-identical.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(SRC);

const { MAC, hintsFor } = require("../helpers/shell-hint-harness.js");

// ── Real fleet rows (byte-faithful shapes) ─────────────────────────────────
const R_WC_CMD =
  "cd ~/YOY/deploy-main && wc -l runtime/path-suggest.js && grep -n 'daily\\|agent profiles\\|not written yet\\|YOY_DATA_ROOT' runtime/path-suggest.js | head -20";
const R_WC_ERR =
  "wc: runtime/path-suggest.js: open: No such file or directory\n[cmd] Command failed: cd ~/YOY/deploy-main && wc -l runtime/path-";

const R_GIT_CMD =
  "cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/projects/source 2>/dev/null && pwd && git rev-parse --abbrev-ref HEAD && git log --oneline -3 && git status --porcelain | head";
const R_GIT_ERR =
  "fatal: not a git repository (or any of the parent directories): .git\n[cmd] Command failed: cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/projects/source 2>/dev/null && pwd && git rev-par";

const R_SEMI_CMD =
  'cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024 && ls -t evidence/ 2>/dev/null | head -10; echo "=== git ==="; cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/projects 2>/dev/null && git log --oneline -5';
const R_SEMI_ERR =
  "fatal: not a git repository (or any of the parent directories): .git\n[cmd] Command failed: cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024 && ls -t evidence";

const R_TIMEOUT_CMD =
  "nc -z -w 3 192.168.0.14 22 && echo LAN22-OPEN || echo LAN22-CLOSED; nc -z -w 3 100.65.243.79 22 && echo TS22-OPEN || echo TS22-CLOSED";
const R_TIMEOUT_ERR =
  "Command timed out after 120 seconds.\n\nPARTIAL output captured before the kill (the command was still running — this is NOT its final result, read it as evidence of how far it got):\nstdout:\nLAN22-CLOSED\nDecide the next step from this output instead of re-running the same command blind.";

test("P3-79: 1. Missing file named by `wc` — no `hides which one broke` ─────────────", () => {
  const h = hintsFor(R_WC_ERR, R_WC_CMD);
  assert.ok(!/hides which one broke/.test(h), "stderr named the failing step:\n" + h);
  assert.ok(!/split into separate calls/.test(h), "splitting loses the `cd` that made the path valid:\n" + h);
  assert.ok(/names it|named|the stderr above|that stderr/i.test(h), "must point at the stderr line:\n" + h);
});

test("P3-79: 2. `fatal: not a git repository` — chain did report the step ───────────", () => {
  const h = hintsFor(R_GIT_ERR, R_GIT_CMD);
  assert.ok(!/hides which one broke/.test(h), "git named the failing step:\n" + h);
  assert.ok(/step|stderr/i.test(h), "still needs a reading of the output:\n" + h);
});

test("P3-79: 3. Same mistake on a `;` chain — the transport was fine ───────────────", () => {
  const h = hintsFor(R_SEMI_ERR, R_SEMI_CMD);
  assert.ok(!/multi-statement lines are unreliable/.test(h), "the `;` chain delivered its output:\n" + h);
  assert.ok(!/hides which one broke/.test(h), "and git said exactly what broke:\n" + h);
});

test("P3-79: 4. A timeout is not a quoting problem — no shape hints at all ───────────", () => {
  const h = hintsFor(R_TIMEOUT_ERR, R_TIMEOUT_CMD);
  assert.ok(!/multi-statement lines are unreliable/.test(h), "timeout must not be sold as a `;` issue:\n" + h);
  assert.ok(!/hides which one broke/.test(h), "timeout must not be sold as an `&&` issue:\n" + h);
  assert.ok(!/split into separate calls/.test(h), "the transport already worked (LAN22-CLOSED printed):\n" + h);
});

test("P3-79: 5. Parse errors keep the historical shape advice ──────────────────────", () => {
  {
    const h = hintsFor("bash: syntax error near unexpected token `;'", "cat /tmp/a; cat /tmp/b");
    // [P3-106 2026-10-30] SUPERSEDED for parse errors: bash exits 2 at PARSE time
    // and runs nothing, so the `;` shape claim was the wrong lead. Token named instead.
    assert.ok(/never RAN/.test(h), "real parse failure now says nothing ran:\n" + h);
    assert.ok(!/multi-statement lines are unreliable/.test(h), "and withdraws the `;` claim:\n" + h);
  }
  {
    const cmd = "cd /x && ls /y && cat /z";
    const h = hintsFor("bash: syntax error near unexpected token `&&'", cmd);
    assert.ok(/never RAN/.test(h), "real parse failure now says nothing ran:\n" + h);
    assert.ok(!/hides which one broke/.test(h), "and withdraws the `&&` claim:\n" + h);
  }
  {
    const cmd = "cd /x && ls /y && cat /z";
    const h = hintsFor("bash: /usr/bin/foo: command not found", cmd);
    assert.ok(/hides which one broke/.test(h), "`command not found` is a shape/platform issue:\n" + h);
  }
});

test("P3-79: 6. `no stderr` rows are unchanged (P3-63 owns those) ───────────────────", () => {
  const cmd = "cd /x && ls /y && cat /z";
  const h = hintsFor("Exit code 1 with no stderr. No output.\n[cmd] Command failed: cd /x && ls /y", cmd);
  assert.ok(/hides which one broke/.test(h), "no-stderr rows must keep the legacy wording:\n" + h);
});

test("P3-79: 7. No failure text → byte-identical historical hints ───────────────────", () => {
  const h = shellPreflightHints("cd /x && ls /y && cat /z", MAC).join(" ");
  assert.ok(/hides which one broke/.test(h), "no evidence means no change: " + h);
  const s = shellPreflightHints("ls /a ; ls /b", MAC).join(" ");
  assert.ok(/multi-statement lines are unreliable/.test(s), "no evidence means no change: " + s);
});

test("P3-79: 8. A named failure never ends up hint-less ────────────────────────────", () => {
  // `;`-only chain, real stderr, nothing else matches: the shape claim is
  // withdrawn, so replace it with the plain reading instead of going silent.
  const cmd = "cd /tmp; cd /nope-dir-xyz && ls";
  const err =
    "fatal: not a git repository (or any of the parent directories): .git\n[cmd] Command failed: cd /tmp; cd /nope";
  const h = hintsFor(err, cmd);
  assert.ok(h.length > 0, "suppressing a false claim must not produce silent failure");
  assert.ok(!/multi-statement lines are unreliable/.test(h), "still no false `;` claim:\n" + h);
});

test("P3-79: 9. Success is never touched ────────────────────────────────────────────", () => {
  const ok = { success: true, output: R_GIT_ERR };
  assert.deepStrictEqual(attachShellHints(ok, R_GIT_CMD, MAC), ok);
});

test("P3-79: 10. Windows keeps its own hint set ─────────────────────────────────────", () => {
  const h = hintsFor(R_GIT_ERR, R_GIT_CMD, { platform: "win32" });
  assert.ok(!/multi-statement lines are unreliable/.test(h), "bash shape hints never reach win32:\n" + h);
});
