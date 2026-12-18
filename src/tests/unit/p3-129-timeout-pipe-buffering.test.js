/**
 * p3-129-timeout-pipe-buffering.test.js — [P3-129 2026-10-31 fleet audit]
 *
 * Evidence (600 real failure rows, Eric + Fay + GraceRoy, 3 days ending
 * 2026-10-31 01:35Z): 33 rows were `Command timed out after N seconds`; 19 of
 * those captured ZERO bytes, and 15 of those 19 ended in a text filter
 * (`| head -5`, `| tail -5`, `| head -30`, …).
 *
 * Why that matters: the tool captures stdout through a PIPE, so a filter stage
 * runs with block buffering (4 KB) and flushes only when it exits — the kill
 * arrives first. Producer and filter can both be healthy and the row still says
 * "NO OUTPUT AT ALL". The old text then asserted "so it HUNG rather than ran
 * slowly" and advised `--yes` / `curl --max-time` / "raising the timeout alone
 * reproduces the same hang" — a false diagnosis for 79% of zero-byte timeouts,
 * pointing away from the only thing that would have worked (drop the pipe and
 * write to a log).
 *
 * Real rows under test (verbatim, trimmed):
 *   Fay 2026-10-31T01:31:12Z  300s
 *     cd …/shopfitter/ame3 && python3 scripts/deploy_pages.py 2>&1 | tail -5 && echo "===DEPLOY EXIT: $?==="
 *   GraceRoy 2026-10-31T01:30:55Z  600s
 *     mdfind -name 'fay-to-grace' 2>/dev/null | head -10; echo '---'; find … | head -10; …
 *
 * Contract:
 *   1. zero bytes + trailing buffering filter → "not proof it hung" + one probe,
 *      and FIX (a) stops telling the model to raise the timeout
 *   2. no command / no pipe / redirected / --line-buffered / `| cat` → the old
 *      byte-identical text (this is an additive diagnosis, not a rewrite)
 *   3. partial output is unaffected — the buffering claim needs zero bytes
 *   4. the mechanism is real, verified against child_process in this file
 */

const { runUnderTimeout } = require("../helpers/run-under-timeout");
const { timeoutEvidence, bufferingFinalStage } = require("../../runtime/shell-timeout");
const { _buildShellTimeoutMessage } = require("../../tool-handlers/file-ops-tools");

const FAY_CMD =
  'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 scripts/deploy_pages.py 2>&1 | tail -5 && echo "===DEPLOY EXIT: $?==="';
const GRACE_CMD =
  "mdfind -name 'fay-to-grace' 2>/dev/null | head -10; echo '---'; find /Users/macmini1 -maxdepth 5 -name '*fay*grace*' -not -path '*/Library/*' 2>/dev/null | head -10; echo '---'; ls -la /Users/macmini1/YOY/GraceRoy/workspace/projects/ 2>/dev/null | head -30";

const OLD_HUNG = "so it HUNG rather than ran slowly. Usual causes: it is waiting on interactive input";

// One owner for the zero-byte premise: all three probes hand-copied
// { stdout: "", stderr: "" } and the literal exit code 1, so changing what
// "zero bytes" means was a 3-site edit that could drift. One owner for the
// "not a hang" pair as well — both real rows asserted it line-for-line.
const ZERO_BYTES = { stdout: "", stderr: "" };
const zeroByteMessage = (cmd, timeoutSec) => _buildShellTimeoutMessage(cmd, 1, timeoutSec, ZERO_BYTES);
const expectNoHangClaim = (msg) => {
  expect(msg).toContain("NOT proof it hung");
  expect(msg).not.toContain(OLD_HUNG);
};

describe("P3-129 — zero-byte timeout through a pipe is buffering, not a hang", () => {
  test("detector names the filter stage in the two real fleet commands", () => {
    expect(bufferingFinalStage(FAY_CMD)).toMatchObject({ stage: "tail" });
    expect(bufferingFinalStage(FAY_CMD).text).toBe("tail -5");
    expect(bufferingFinalStage(GRACE_CMD)).toMatchObject({ stage: "head" });
    expect(bufferingFinalStage(GRACE_CMD).text).toBe("head -30");
  });

  // Both real rows make the same claim — one body owns it, not two hand-copies.
  // A row differs only in (1) the filter it ends on and (2) the wording of its
  // own FIX-(a) sentence, so those are the only per-row data.
  const FLEET_ROWS = [
    { row: "Fay", cmd: FAY_CMD, secs: 300, filter: "tail -5", fixA: "is what swallowed the output" },
    {
      row: "GraceRoy",
      cmd: GRACE_CMD,
      secs: 600,
      filter: "head -30",
      fixA: "do NOT re-call this with a bigger timeout",
    },
  ];

  test.each(FLEET_ROWS)("$row row: not proof it hung, names its filter, one probe, no bigger timeout", ({
    cmd,
    secs,
    filter,
    fixA,
  }) => {
    const msg = zeroByteMessage(cmd, secs);
    expectNoHangClaim(msg);
    expect(msg).toContain("`| " + filter + "`");
    expect(msg).toContain("4 KB block");
    // the probe must be a single actionable call, not "try again"
    expect(msg).toContain("> /tmp/run.log 2>&1 &");
    expect(msg).toContain("tail -5 /tmp/run.log");
    // item (a) must STOP recommending a bigger timeout — that repeats the pipe
    expect(msg).not.toContain("re-call with timeout: " + secs);
    expect(msg).toContain(fixA);
  });

  test("backward compatible: no command given → byte-identical old text", () => {
    expect(timeoutEvidence(undefined, undefined)).toBe("");
    const twoArg = timeoutEvidence("", "");
    expect(twoArg).toContain(OLD_HUNG);
    expect(twoArg).toContain("Raising the timeout alone reproduces the same hang.");
    // 3rd arg undefined but a non-piped command → same old text
    expect(timeoutEvidence("", "", "python3 build.py")).toBe(twoArg);
  });

  test("negative controls: no trailing filter → old text, no buffering claim", () => {
    const cases = [
      'grep -E "alpha|beta" /tmp/x.log', // quoted pipe is not a pipeline
      "sort a.txt || echo or-branch", // logical OR is not a pipeline
      "cat /tmp/x.log | cat", // cat streams — excluded on purpose
      "cat /tmp/x.log | grep --line-buffered ERROR", // caller already unbuffered it
      "cat /tmp/x.log | head -5 > /tmp/y.log", // redirects to a file, not our pipe
      "cat > /tmp/_b.sh <<'EOS'\ncat x | tail -5\nEOS\nbash /tmp/_b.sh", // pipe is heredoc DATA
      "python3 build.py", // no pipe at all
    ];
    for (const cmd of cases) {
      const msg = timeoutEvidence("", "", cmd);
      expect(bufferingFinalStage(cmd)).toBe(null);
      expect(msg).toContain(OLD_HUNG);
      expect(msg).not.toContain("4 KB block");
    }
  });

  test("partial output keeps its PARTIAL text (buffering claim needs zero bytes)", () => {
    const msg = timeoutEvidence("line 1\nline 2", "", FAY_CMD);
    expect(msg).toContain("PARTIAL output captured before the kill");
    expect(msg).not.toContain("4 KB block");
  });

  test("a scan note still wins clause (a) — measured beats inferred", () => {
    const msg = zeroByteMessage("find / -name x | head -5", 600);
    expect(msg).toContain("do NOT re-call this with a bigger timeout");
    expect(msg).not.toContain("swallowed the output");
  });

  test.skipIf(process.platform === "win32")(
    // TODO(charles): possible REAL Windows divergence — flagged for cross-platform review (Ivan/Jason lane)
    "the mechanism is real: identical producer, pipe → 0 bytes, bare → bytes",
    async () => {
      // process.execPath, not `node`: the child shell's PATH is not ours (verified on
      // mini2, where a bare `node` is not on it and the run died before the kill).
      const producer = `"${process.execPath}" -e "console.log('PROGRESS');setTimeout(()=>{},5000)"`;
      const piped = await runUnderTimeout(`${producer} | head -5`);
      const bare = await runUnderTimeout(producer);
      expect(piped.killed).toBe(true);
      expect(piped.stdout).toBe(""); // ← the old code called this "it HUNG"
      expect(bare.killed).toBe(true);
      expect(bare.stdout).toContain("PROGRESS"); // producer was healthy all along
    },
    20000,
  );
});
