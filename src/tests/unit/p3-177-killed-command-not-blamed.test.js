/**
 * P3-177 — a KILLED command must not be accused of its partial output.
 *
 * Evidence: 1,200-row fleet sample (6 agents × 200, 2026-10-27T19:54Z..
 * 2026-11-01T22:05Z). 120 rows were `Command timed out after N seconds`; 2 of
 * them carried a PARTIAL stderr line `cat: <log>: No such file or directory`
 * (the log the still-running script had not written yet) and the preflight
 * answered:
 *   "path does not exist — verify with list_directory on the parent dir (or
 *    search_code for the filename) before reading/editing; paths in memories
 *    may be stale"
 * David 2026-10-28T05:39:53Z (120 s kill, `cat: evidence/W279/_rig.log`) and
 * GraceRoy 2026-11-01T20:47:30Z (70 s kill, `cat: ../raw/gap71/…log`). Both
 * rows ALREADY carried the timeout FIX block (background it / raise timeout),
 * so the extra claim pointed at a path that was not the failure and buried the
 * only fix a 70/120 s ceiling has. Both had spent the turn on a long op.
 *
 * Contract under test:
 *  1. a kill + partial ENOENT gets the kill line, never the path claim;
 *  2. a kill + heredoc gets no "most brittle shape" accusation (same one-way
 *     rule the `;` and `&&` claims have followed since P3-63/P3-79);
 *  3. a real ENOENT on a command that actually returned still gets the path
 *     claim (no regression);
 *  4. an ssh connect timeout keeps its P3-120 transport hint and no kill line
 *     (the family that already owns connection failures);
 *  5. a plain kill with no misleading evidence stays exactly as it is (zero
 *     extra hints — the timeout FIX block already owns the turn).
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };
const PATH_CLAIM = /path does not exist — verify with list_directory/;
const HEREDOC_CLAIM = /multi-line heredocs are the most brittle shape/;
const KILL_LINE = /the timeout KILLED this command/;

/** Split the appended hint block back into individual claims. */
function appendedHints(result, before) {
  const err = result.error || "";
  const tail = err.startsWith(before) ? err.slice(before.length) : err;
  return (
    tail
      .replace(/^[\s\S]*?shell preflight:/, "")
      .split("\u2022")
      .map((s) => s.trim())
      .filter(Boolean)
      // [DNA-T1 2026-11-02] the DNA recall POINTER is not a diagnosis hint —
      // these tests count causal claims only.
      .filter((s) => !/^\[DNA recall\]/.test(s))
  );
}

function fromResult(cmd, err, opts = MAC) {
  const res = attachShellHints({ success: false, error: err, stderr: "" }, cmd, opts);
  return appendedHints(res, err);
}

/** David 2026-10-28T05:39:53Z, decoded verbatim (120 s kill). */
const DAVID = [
  "Command timed out after 120 seconds.",
  "",
  "PARTIAL output captured before the kill (the command was still running — this is NOT its final result, read it as evidence of how far it got):",
  "stderr:",
  "cat: evidence/W279/_rig.log: No such file or directory",
  "stdout:",
  "PID=51910",
  "START_UTC=2026-10-28T05:37:53Z",
  "=== EARLY LOG ===",
].join("\n");

/** GraceRoy 2026-11-01T20:47:30Z, decoded verbatim (70 s kill). */
const GRACE = [
  "Command timed out after 70 seconds.",
  "",
  "PARTIAL output captured before the kill (the command was still running — this is NOT its final result, read it as evidence of how far it got):",
  "stderr:",
  "cat: ../raw/gap71/v3_it_ko_th_0746.log: No such file or directory",
  "stdout:",
  "PID=12504",
  "=== log so far ===",
].join("\n");

const RIG = 'PID=$!; echo "PID=$PID"; cat evidence/W279/_rig.log';

describe("P3-177 — a killed command is not blamed for its partial output", () => {
  test("G1: David's 120 s kill says the timeout killed it, not 'path does not exist'", () => {
    const h = fromResult(RIG, DAVID);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    assert.match(h[0], KILL_LINE);
    assert.match(h[0], /evidence of how far it got, not the cause/);
    assert.match(h[0], /nohup <cmd> > \/tmp\/task\.log 2>&1 &/, "must carry the background fix");
    assert.doesNotMatch(h[0], PATH_CLAIM);
  });

  test("G2: GraceRoy's 70 s kill — same answer, and the path claim is withdrawn", () => {
    const h = fromResult("cat ../raw/gap71/v3_it_ko_th_0746.log; sleep 90", GRACE);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    assert.match(h[0], KILL_LINE);
    assert.doesNotMatch(h[0], PATH_CLAIM);
  });

  test("G3: a kill never accuses the heredoc shape", () => {
    const cmd = "cat > /tmp/probe.sh <<'EOS'\ndate\nps -eo pid,etime,args | grep run.py\nEOS\nbash /tmp/probe.sh";
    const tail = "Command timed out after 120 seconds.\n\nPARTIAL output captured before the kill:";
    const viaFacade = shellPreflightHints(cmd, MAC, tail);
    for (const hint of viaFacade) assert.doesNotMatch(hint, HEREDOC_CLAIM);
    for (const hint of fromResult(cmd, tail)) assert.doesNotMatch(hint, HEREDOC_CLAIM);
  });

  test("G4: a real ENOENT from a command that returned still gets the path claim", () => {
    const err = "cat: evidence/W279/_rig.log: No such file or directory\nExit code 1";
    const h = fromResult("cat evidence/W279/_rig.log", err);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    assert.match(h[0], PATH_CLAIM);
    assert.doesNotMatch(h[0], KILL_LINE);
  });

  test("G5: an ssh connect timeout keeps its transport hint and is not called a kill", () => {
    const cmd = 'ssh yoy_win_r1 "bash /tmp/probe.sh"';
    const err = "ssh: connect to host 100.78.145.98 port 22: Operation timed out\n[cmd] Command failed: ssh yoy_win_r1";
    const h = fromResult(cmd, err);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    assert.match(h[0], /is a connection-level failure/);
    assert.doesNotMatch(h[0], KILL_LINE);
    assert.doesNotMatch(h[0], PATH_CLAIM);
  });

  test("G6: a plain kill with no misleading evidence gets no extra paragraph", () => {
    const err = "Command timed out after 600 seconds.\n\nNO OUTPUT AT ALL before the kill.";
    const h = fromResult("npm test", err);
    assert.deepStrictEqual(h, [], "the timeout FIX block owns this turn; got: " + JSON.stringify(h));
  });
});
