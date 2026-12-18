/**
 * p3-32-shell-timeout-partial-output.test.js — [P3-32 2026-10-27 fleet audit]
 *
 * Evidence (6h window, 2026-10-27 21:02): 104 failures, and the largest single
 * class was shell_exec timeout — 27, ahead of exit-nonzero (19) and missing-file
 * (15). Every one of them surfaced ONLY the FIX advice: child_process.exec hands
 * the callback the bytes it already collected, but the timeout branch resolved
 * `{success:false, error: <advice>}` and dropped stdout/stderr. After a 120s wait
 * the model was told "run it in the background" while being shown nothing about
 * what the command had actually done — so it re-ran the command unchanged or
 * guessed. Same defect class P1-10 fixed for exit!=0; the timeout path was missed.
 *
 * Contract under test:
 *   1. partial bytes (stderr first, then stdout) appear in the timeout error
 *   2. they are labelled PARTIAL — a killed run's output is evidence, not a result
 *   3. zero bytes says HUNG (not slow) and names the interactive-stdin cause
 *   4. advice (FIX) still follows the evidence; the 3-arg call shape is unchanged
 */

const os = require("os");
const path = require("path");
const fs = require("fs");
const { ToolExecutor } = require("../../tool-executor");
const { timeoutEvidence, EVIDENCE_TAIL } = require("../../runtime/shell-timeout");
const { _buildShellTimeoutMessage } = require("../../tool-handlers/shell-timeout-diag-family");

const SRC_PATH = path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"); // [AME C592] call-site now in engine family

async function shell(args) {
  const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "p3-32-shell-t") });
  return ex._caseDesktopCoreFamily("shell_exec", args);
}

// [P3-32 debt] single owner for the call shape; was 6 hand-copies of the 120 literal.
const TIMEOUT_S = 120;
const msgFor = (cmd, streams, nth = 1) => _buildShellTimeoutMessage(cmd, nth, TIMEOUT_S, streams);

// [P3-32 debt] single owner for the two evidence contracts. Both were hand-spelled
// at the unit site AND the E2E site (2 copies each), so a wording change meant
// hunting 4 places and the copies could drift apart unnoticed.
const PARTIAL_LABEL = "PARTIAL output captured before the kill";
const HANG_LABEL = "NO OUTPUT AT ALL";
/** a killed run shows evidence, labelled as evidence, then the advice */
const expectPartialEvidence = (msg) => {
  expect(msg).toContain(PARTIAL_LABEL);
  expect(msg).toContain("FIX:");
};
/** zero bytes means HUNG, not slow */
const expectHung = (msg) => {
  expect(msg).toContain(HANG_LABEL);
  expect(msg).toContain("HUNG");
};

describe("P3-32 — a timed-out shell_exec must show what it produced", () => {
  test("no streams passed → message shape unchanged (backward compatible)", () => {
    expect(timeoutEvidence(undefined, undefined)).toBe("");
    const msg = msgFor("find / -name x");
    expect(msg).toContain("Command timed out after 120 seconds. FIX:");
    expect(msg).not.toContain("PARTIAL");
    expect(msg).not.toContain("NO OUTPUT AT ALL");
    // P2-4 contract intact
    expect(msg).toContain("mdfind");
    expect(msg).toContain("NOT-FOUND");
  });

  test("stderr tail is shown FIRST, then stdout, both labelled, advice still last", () => {
    const msg = msgFor("npx vitest run", {
      stdout: "RUN v3.2.4\n ✓ 6810 tests\nprobe-stdout-marker\n",
      stderr: "Error: probe-stderr-marker exploded\n",
    });
    expectPartialEvidence(msg);
    expect(msg).toContain("NOT its final result");
    expect(msg).toContain("probe-stderr-marker");
    expect(msg).toContain("probe-stdout-marker");
    // stderr before stdout (2026-09-12 contract: real error first)
    expect(msg.indexOf("probe-stderr-marker")).toBeLessThan(msg.indexOf("probe-stdout-marker"));
    // evidence before advice
    expect(msg.indexOf(PARTIAL_LABEL)).toBeLessThan(msg.indexOf("FIX:"));
    expect(msg).toContain("timeout: 300");
  });

  test("zero bytes → HUNG, not slow (+ names interactive stdin and no-TTY)", () => {
    const msg = msgFor("supabase login", { stdout: "", stderr: "" });
    expectHung(msg);
    expect(msg).toContain("stdin is not a TTY");
    expect(msg).toContain("Raising the timeout alone");
    expect(msg).not.toContain("PARTIAL output");
    // advice still present
    expect(msg).toContain("FIX:");
  });

  test("tail is bounded and marked truncated (no 4MB dump into context)", () => {
    const big = "HEAD-MARKER-" + "x".repeat(6000) + "-TAIL-MARKER";
    const msg = msgFor("npm test", { stdout: big });
    expect(msg).toContain("-TAIL-MARKER"); // the end is what matters
    expect(msg).toContain("…(truncated)");
    expect(msg).not.toContain("HEAD-MARKER");
    expect(msg.length).toBeLessThan(EVIDENCE_TAIL * 2 + 900);
  });

  test("interactive fingerprint adds the non-TTY hint", () => {
    const msg = msgFor("ssh host", { stdout: "Password:", stderr: "" });
    expect(msg).toContain("interactive prompt");
    expect(msg).toContain("non-interactive");
  });

  test("repeated-timeout escalation still leads (P2-4) with evidence inside", () => {
    const msg = msgFor("find ~ -name ame2", { stdout: "still walking...\n" }, 3);
    expect(msg.startsWith("⚠️ This EXACT command has now timed out 3 times")).toBe(true);
    expect(msg).toContain("DO NOT retry it unchanged");
    expect(msg).toContain("still walking");
  });

  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): unix shell semantics — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
    "E2E: partial stdout survives the real kill",
    async () => {
      const r = await shell({
        command: `node -e 'console.log("p3-32-marker-before-kill"); setTimeout(()=>{}, 20000)'`,
        timeout: 5,
      });
      expect(r.success).toBe(false);
      expect(r.error).toContain("Command timed out after 5 seconds.");
      expectPartialEvidence(r.error);
      expect(r.error).toContain("p3-32-marker-before-kill");
    },
    30000,
  );

  test("E2E: a command that prints nothing is reported as a hang, not as slow", async () => {
    const r = await shell({ command: "sleep 20", timeout: 5 });
    expect(r.success).toBe(false);
    expectHung(r.error);
  }, 30000);

  test("source guard: the timeout branch passes the collected streams in", () => {
    // [AME C591] _buildShellTimeoutMessage band moved verbatim to shell-timeout-diag-family.js;
    // the marker lives there now, the _SHELL_TIMEOUT_MS call-site lives in shell-exec-engine-family.js ([AME C592]).
    const FAM_PATH = path.join(__dirname, "../../tool-handlers/shell-timeout-diag-family.js");
    const src = fs.readFileSync(SRC_PATH, "utf8");
    const fam = fs.readFileSync(FAM_PATH, "utf8");
    expect(fam).toContain("[P3-32 2026-10-27]");
    // the old one-arg timeout resolve (the bug) must not come back
    expect(/_SHELL_TIMEOUT_MS \/ 1000\)\s*\}\);/.test(src)).toBe(false);
    // [re-pin 2026-11-18] #3646 exec-callback split: the payload object moved
    // into the single-owner fn _buildTimeoutPayload(command, stdout, stderr, ms)
    // — the collected streams are still passed THROUGH to the timeout message.
    expect(src).toContain("resolve(_buildTimeoutPayload(command, stdout, stderr, _SHELL_TIMEOUT_MS))");
    expect(src).toContain("function _buildTimeoutPayload(command, stdout, stderr, timeoutMs)");
  });
});
