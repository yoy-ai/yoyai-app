/**
 * P3-176 — bash arithmetic: `error token is "…"`.
 *
 * Evidence (fleet failure logs, 5 agent machines, 1,000 rows
 * 2026-10-27T19:54Z..2026-11-01T21:26Z): SIX rows carry bash's arithmetic
 * refusal, from two agents (GraceRoy 4, HugoDay 2), all inside one evening.
 * Every one of them got the WRONG hint — "`;` multi-statement lines are
 * unreliable in this shell wrapper — split into ONE command per call" — while
 * bash was naming the exact token it refused:
 *
 *   GraceRoy 2026-11-01T14:58:06Z  L=$(cat /tmp/group_ame_lock)
 *                                  age=$(( $(date +%s) - L ))
 *     → bash: 1793545051 grace-roy-competitor-shift: syntax error in expression
 *       (error token is "grace-roy-competitor-shift")
 *     (a lock file written as `<epoch> <label>`)
 *   GraceRoy 15:00:46 / 15:03:33 / 15:25:04Z — the same maths rewritten 4× in
 *     27 minutes, each time split differently, each time the same rejection.
 *   HugoDay 2026-11-01T20:11:50Z  $(( NOW*1000 - BEAT_MS )) where the JSON
 *     `beat` is a float
 *     → bash: 1793563450.0: syntax error: invalid arithmetic operator
 *       (error token is ".0")
 *   HugoDay 21:26:54Z — the identical expression again, 75 minutes later.
 *
 * MEASURED on this host (Darwin 25.6.0, GNU bash 3.2.57(1)-release):
 *   L=$(cat f) with f = "1793545051 grace-roy-competitor-shift"
 *     → bash: 1793545051 grace-…: syntax error in expression (error token is "grace-…")
 *   B=1793563450.0; $(( NOW*1000 - B ))
 *     → bash: 1793563450.0: syntax error: invalid arithmetic operator (error token is ".0")
 *   L=$(awk '{print int($1)}' f) → age=24106s   (fixed)
 *   L=$(cut -d' ' -f1 f)         → age=24106s   (fixed)
 *   B=${B%%.*}; $(( NOW*1000 - B )) → 1791775593550 (fixed)
 *
 * Contract under test:
 *  1. the label case names the refused word and gives the digit-only fixes;
 *  2. the float case names `${X%%.*}` and says integers only;
 *  3. a value fed straight from `$(cat …)` is told to resolve it to a variable;
 *  4. `;` / `&&` shape claims and the generic catch-all are withdrawn;
 *  5. unrelated failures stay silent (no `$((`, python traceback quoting the
 *     words, a normal non-zero exit) and Windows keeps its own branch.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "arith-error.js");
const { shellPreflightHints } = require(SRC);
const { _arithErrorHint } = require(MOD);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const MAC = { platform: "darwin" };
const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const CHAIN_CLAIM = /in a `&&` chain, ANY failing step/;
const CATCH_ALL = /this command DID run and the stderr above names what failed/;
const RAN_CLAIM = /The command DID run/;

/** GraceRoy 2026-11-01T14:58:06Z, decoded verbatim. */
const GRACE_LABEL =
  'echo "NOW: $(date +%s) $(date)"; if [ -f /tmp/group_ame_lock ]; then L=$(cat /tmp/group_ame_lock); echo "LOCK_EXISTS ts=$L age=$(( $(date +%s) - L ))s"; else echo "NO_LOCK"; fi';
const GRACE_LABEL_TAIL =
  '/bin/bash: 1793545051 grace-roy-competitor-shift: syntax error in expression (error token is "grace-roy-competitor-shift")\nExit code 1 with no stderr.';

/** GraceRoy 2026-11-01T15:00:46Z — the `$(cat …)` inside the maths. */
const GRACE_SUBST =
  'if [ -f /tmp/group_ame_lock ]; then echo "LOCK_EXISTS"; echo "LOCK_TS=$(cat /tmp/group_ame_lock)"; echo "NOW=$(date +%s)"; echo "AGE_SEC=$(( $(date +%s) - $(cat /tmp/group_ame_lock) ))"; else echo "NO_LOCK"; echo "NOW=$(date +%s)"; fi';
const GRACE_SUBST_TAIL =
  '/bin/bash: 1793545246 - 1793545051 grace-roy-competitor-shift : syntax error in expression (error token is "grace-roy-competitor-shift ")\nExit code 1 with no stderr.';

/** HugoDay 2026-11-01T20:11:50Z, decoded verbatim (float `beat`). */
const HUGO_FLOAT = `if [ -e /tmp/ame-hugo-STOP-TASK ] || [ -e /Users/macmini1/YOY/HugoDay/AME/STOP ]; then
  echo "STOP-FOUND — zero action exit"
else
  echo "NO-STOP"
  NOW=$(date +%s)
  BEAT_MS=$(python3 -c "import json;d=json.load(open('/Users/macmini1/YOY/HugoDay/AME/.cycle-lock.json'));print(d.get('beat',''))" 2>/dev/null)
  AGE_MS=$(( NOW*1000 - BEAT_MS ))
fi`;
const HUGO_FLOAT_TAIL =
  '/bin/bash: line 14: 1793563450.0: syntax error: invalid arithmetic operator (error token is ".0")\nExit code 1 with no stderr.';

describe("P3-176 bash arithmetic refuses a non-integer value", () => {
  test("the label case names the refused word and the digit-only fix", () => {
    const h = hints(GRACE_LABEL, GRACE_LABEL_TAIL);
    assert.equal(h.length, 1, "exactly one hint");
    assert.match(h[0], /arithmetic parser refused/);
    assert.match(h[0], /grace-roy-competitor-shift/, "must quote the refused token");
    assert.match(h[0], /awk '\{print int\(\$1\)\}'/, "must name the awk integer read");
    assert.match(h[0], /cut -d' ' -f1/, "or cut the label off");
    assert.match(h[0], /INTEGER-ONLY|integers only/i);
    assert.match(h[0], RAN_CLAIM);
  });

  test("the float case says `${X%%.*}` and that $(( )) is integer-only", () => {
    const h = hints(HUGO_FLOAT, HUGO_FLOAT_TAIL);
    assert.equal(h.length, 1);
    assert.match(h[0], /here is INTEGER-ONLY/);
    assert.match(h[0], /\$\{B%%\.\*\}|\$\{[A-Za-z_]+%%\.\*\}/, "must give the truncation idiom");
    assert.match(h[0], /DECIMAL/);
  });

  test("a value cat-ed straight into the maths is told to name it first", () => {
    const h = hints(GRACE_SUBST, GRACE_SUBST_TAIL);
    assert.equal(h.length, 1);
    assert.match(h[0], /resolve it to an integer in a separate variable/);
    assert.match(h[0], /\$\{[A-Za-z_]+%%\.\*\}/);
  });

  test("the `;` and `&&` shape claims stand down — bash named the token", () => {
    for (const [cmd, tail] of [
      [GRACE_LABEL, GRACE_LABEL_TAIL],
      [GRACE_SUBST, GRACE_SUBST_TAIL],
      [HUGO_FLOAT, HUGO_FLOAT_TAIL],
    ]) {
      const h = hints(cmd, tail);
      assert.equal(h.length, 1, `no extra claims for ${cmd.slice(0, 40)}`);
      assert.doesNotMatch(h[0], SEMI_CLAIM);
      assert.doesNotMatch(h[0], CHAIN_CLAIM);
      assert.doesNotMatch(h[0], CATCH_ALL);
    }
  });

  test("the hint says re-sending unchanged cannot help", () => {
    const h = hints(GRACE_LABEL, GRACE_LABEL_TAIL);
    assert.match(h[0], /re-sending this line unchanged will be refused for the same token/);
  });

  test("a python traceback quoting the same words stays silent", () => {
    const cmd = `python3 - <<'PY'\nraise ValueError('syntax error in expression (error token is "x")')\nPY`;
    const tail = `Traceback (most recent call last):\n  File "<stdin>", line 2, in <module>\nValueError: syntax error in expression (error token is "x")\nExit code 1 with no stderr.`;
    assert.equal(_arithErrorHint(cmd, tail), null, "only a shell command reaches bash's parser");
    assert.equal(hints(cmd, tail).filter((x) => /arithmetic parser refused/.test(x)).length, 0);
  });

  test("a shell failure with no error token stays silent", () => {
    const cmd = "NOW=$(date +%s); echo $(( NOW - 1 ))";
    const tail = "ls: /tmp/nope: No such file or directory\nExit code 1 with no stderr.";
    assert.equal(_arithErrorHint(cmd, tail), null);
  });

  test("Windows keeps the PowerShell branch", () => {
    const h = shellPreflightHints(GRACE_LABEL, { platform: "win32" }, fail(GRACE_LABEL, GRACE_LABEL_TAIL));
    assert.equal(h.filter((x) => /arithmetic parser refused/.test(x)).length, 0);
  });

  test("attachShellHints leaves a successful result untouched", () => {
    const { attachShellHints } = require(SRC);
    const res = { success: true, output: "$(( 1 + 1 )) => 2" };
    assert.deepEqual(attachShellHints(res, GRACE_LABEL, MAC), res);
  });
});
