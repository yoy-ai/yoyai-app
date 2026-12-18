/**
 * P3-192 — a pure `&&` chain that printed NOTHING is owned by its FIRST step,
 * and the absence it reports is the ANSWER, not a reason to re-phrase the tail.
 *
 * GraceRoy, local failure log 2026-10-28T13:11Z..2026-11-02T05:11Z — 8 rows over
 * 7.5 h, all the same AME shift-lock check (verbatim args.command, 3 of them):
 *
 *   14:16:18Z `ls -la /tmp/group_ame_lock 2>/dev/null && echo "--- AGE ---"
 *              && echo $(( $(date +%s) - $(cat /tmp/group_ame_lock) )) && …`
 *   17:14:24Z `ls -la /tmp/group_ame_lock 2>/dev/null && echo "---LOCK_EPOCH---"
 *              && cat /tmp/group_ame_lock 2>/dev/null && echo "---NOW---" && date +%s
 *              && echo "---AGE_SEC---" && echo $(( $(date +%s) - $(cat /tmp/group_ame_lock 2>/dev/null || echo 0) ))`
 *   21:43:05Z `ls -la /tmp/group_ame_lock 2>/dev/null && … && date`
 *
 *   → every reply was `Exit code 1 with no stderr. No output.` — zero stdout, so
 *     bash stopped AT the first `ls` and no `echo`/`date`/`cat` ever ran.
 *
 * What the wrapper said instead:
 *  • 5 rows got P3-149's text, which names the probes but never says WHICH step
 *    owns the code, and closes with "use a name that appears in the output
 *    above, or create it" — there IS no output above (the whole point), and
 *    "create it" is the wrong verb for a lock file.
 *  • 3 rows (the `$(( … ))` variants) got NOTHING from P3-149 at all: the
 *    arithmetic body `( NOW - $(cat … 2>/dev/null || echo 0) )` was scanned as a
 *    command statement, `_asProbe` said null, and the hint bailed out silently —
 *    so they fell through to P3-86's "drop THAT ONE token and re-run", the exact
 *    advice that restarts the loop.
 *  • the `&&` shape hint ("split into separate calls") also fired on some rows:
 *    splitting a chain whose first step is false costs MORE turns and still
 *    produces no age/contents.
 *
 * Three one-way fixes, all inside `shell-preflight/existence-probe.js`:
 *  1. `_stripParens()` — a statement is judged on its OWN text, so a suppressor
 *     inside `$( … )` no longer vetoes the statement that merely contains it.
 *  2. arithmetic `$(( … ))` bodies are scanned for their inner `$( … )`
 *     commands instead of being treated as one opaque command statement.
 *  3. `_ampChainOwner()` — when every join is `&&` and the wrapper said "No
 *     output", the first silenced probe provably owns exit 1: name it, state
 *     the absence as the verdict, and withdraw the `&&`/P3-86 advice.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "existence-probe.js");
const { shellPreflightHints } = require(SRC);
const { _ampChainOwner, _stripParens, _statements } = require(MOD);

const MAC = { platform: "darwin" };
const CHAIN_OWNER = /is the FIRST step of this `&&` chain/;
const SETTLED = /its absence is the answer/;
const RERUN_ORDER = /drop THAT ONE token/;
const CHAIN_HIDES_CLAIM = /in a `&&` chain, ANY failing step/;
function hints(cmd, tail) {
  return shellPreflightHints(cmd, MAC, `${tail}\n[cmd] Command failed: ${cmd}`);
}

const LOCK = "/tmp/group_ame_lock";
const EMPTY = "Exit code 1 with no stderr. No output.";

const GRACE_SIMPLE = `ls -la ${LOCK} 2>/dev/null && echo "--- AGE ---" && echo $(( $(date +%s) - $(cat ${LOCK}) )) && echo "--- NOW ---" && date "+%Y-%m-%d %H:%M:%S %Z"`;
const GRACE_ARITH = `ls -la ${LOCK} 2>/dev/null && echo "---LOCK_EPOCH---" && cat ${LOCK} 2>/dev/null && echo "---NOW---" && date +%s && echo "---AGE_SEC---" && echo $(( $(date +%s) - $(cat ${LOCK} 2>/dev/null || echo 0) ))`;
const GRACE_DATE = `ls -la ${LOCK} 2>/dev/null && echo "---LOCK_CONTENT---" && cat ${LOCK} 2>/dev/null && echo "---NOW---" && date +%s && echo "---DATE---" && date`;

describe("P3-192 — the head of an empty `&&` chain owns the exit code", () => {
  test("C1: every GraceRoy row names the `ls` as the owner and settles the lock", () => {
    for (const cmd of [GRACE_SIMPLE, GRACE_ARITH, GRACE_DATE]) {
      const all = hints(cmd, EMPTY).join("\n");
      assert.ok(CHAIN_OWNER.test(all), cmd + "\n→ " + all);
      assert.match(all, /`ls \/tmp\/group_ame_lock 2>\/dev\/null`/, "must name the head: " + all);
      assert.ok(SETTLED.test(all), "absence must be stated as the answer: " + all);
      assert.ok(!RERUN_ORDER.test(all), "P3-86 must stand down: " + all);
      assert.ok(!CHAIN_HIDES_CLAIM.test(all), "splitting is not the fix here: " + all);
    }
  });

  test("C2: the arithmetic row is not silently hint-less anymore", () => {
    const h = hints(GRACE_ARITH, EMPTY);
    assert.ok(h.length > 0, "the `$(( … ))` variant used to produce ZERO hints");
    assert.match(h.join("\n"), /does not exist/);
  });

  test("C3: a chain that DID print something keeps the old reading", () => {
    const out = "Exit code 1 with no stderr. Last output:\n---NOW---\n1793596315";
    const all = hints(GRACE_ARITH, out).join("\n");
    assert.ok(!CHAIN_OWNER.test(all), "with output the head is not provably the owner: " + all);
  });

  test("C4: a `;` chain with empty output is NOT attributed to its first step", () => {
    const cmd = `cat /tmp/ocr_full.txt 2>/dev/null; ls -la /nope 2>/dev/null`;
    assert.strictEqual(_ampChainOwner(cmd), null);
    assert.ok(!CHAIN_OWNER.test(hints(cmd, EMPTY).join("\n")));
  });

  test("C5: a `&&` chain whose head is NOT a silenced probe is not attributed", () => {
    assert.strictEqual(_ampChainOwner(`cd /x && ls -la /nope 2>/dev/null && date`), null);
    assert.strictEqual(_ampChainOwner(`ls -la /nope && date`), null, "head stderr was not silenced");
  });

  test("C6: a real command's silenced stderr still vetoes the probe reading", () => {
    const cmd = `ls -la /tmp/x 2>/dev/null && echo $(( $(python3 -c "print(1)" 2>/dev/null) + 1 ))`;
    assert.strictEqual(_ampChainOwner(cmd), null);
    const all = hints(cmd, EMPTY).join("\n");
    assert.ok(!CHAIN_OWNER.test(all), "python's deleted stderr could be the real cause: " + all);
    assert.ok(!/sits on a READ-ONLY probe/.test(all), all);
  });

  test("C7: loop bodies are never attributed (P3-184 stays true)", () => {
    const cmd = `for f in /a/*.log; do ls -la "$f" 2>/dev/null && echo hi; done && ls /nope 2>/dev/null`;
    assert.strictEqual(_ampChainOwner(cmd), null);
  });
});

describe("P3-192 — scanner units", () => {
  test("S1: `sep` records the join that follows each statement", () => {
    const got = _statements("ls /a 2>/dev/null && cat /b 2>/dev/null; ls /c | head -1");
    assert.deepStrictEqual(
      got.map((s) => s.sep),
      ["&&", ";", "|", ""],
    );
  });

  test("S2: `_stripParens` removes substitution bodies only", () => {
    const got = _stripParens("echo $(( $(cat /x 2>/dev/null) )) 2>/dev/null");
    assert.ok(!/cat|\/x/.test(got), "substitution body must be gone: " + got);
    assert.match(got, /^echo .*2>\/dev\/null$/, got);
    assert.strictEqual(_stripParens("ls -la /x 2>/dev/null"), "ls -la /x 2>/dev/null");
  });

  test("S3: an arithmetic body's silenced probe is attributed at last", () => {
    const cmd = `echo $(( $(cat /tmp/group_ame_lock 2>/dev/null || echo 0) ))`;
    // no `&&` chain ⇒ no owner claim, but the arithmetic no longer hides the probe
    assert.strictEqual(_ampChainOwner(cmd), null);
    assert.match(hints(cmd, EMPTY).join("\n"), /sits on a READ-ONLY probe/);
  });
});
