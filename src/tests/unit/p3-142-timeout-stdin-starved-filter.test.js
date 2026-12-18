/**
 * p3-142-timeout-stdin-starved-filter.test.js — [P3-142 2026-10-31 fleet audit]
 *
 * A third zero-byte timeout shape that neither the "it HUNG" text (P3-32) nor the
 * pipe-buffering rule (P3-129) can name: a text filter started with NO file
 * operand. `grep -c mojibake` has a pattern but no path, so grep reads STDIN —
 * and the tool hands the child a stdin PIPE that nothing closes, so the read
 * never returns. Everything after it waits too, so the window produces zero bytes
 * and the generic text blamed "interactive input / dead network / held lock".
 *
 * Real fleet row under test (verbatim, HugoDay 2026-10-31T06:09:25Z, 120s, 0 bytes):
 *   echo "c468-r40-g1.cjs: $(grep -c mojibake $(true); grep -c $'\xc3\xa2' …/c468-r40-g1.cjs 2>/dev/null || echo 0)"; head -30 …/c468-r40-g1.cjs
 * `$(true)` expands to nothing, so `grep -c mojibake` is left holding only its
 * pattern. The old answer offered "(a) re-call with timeout: 300" — the same wait.
 *
 * Contract:
 *   1. the real row names `grep -c mojibake` and says it has no file operand
 *   2. clause (a) stops offering a bigger timeout in that shape
 *   3. negative controls keep the legacy text: piped stages, quoted pipes,
 *      explicit file operands, `</dev/null`, heredocs, xargs-fed filters
 *   4. P3-129's pipe diagnosis is untouched (`| tail -5` still says buffering)
 *   5. the mechanism is real, verified against child_process in this file
 */

const { runUnderTimeout } = require("../helpers/run-under-timeout");
const { timeoutEvidence, bufferingFinalStage, stdinStarvedFilter } = require("../../runtime/shell-timeout");
const { _buildShellTimeoutMessage } = require("../../tool-handlers/file-ops-tools");

const HUGODAY_CMD =
  "echo \"c468-r40-g1.cjs: $(grep -c mojibake $(true); grep -c $'\\xc3\\xa2' /Users/macmini1/YOY/HugoDay/workspace/projects/AME/c468-r40-g1.cjs 2>/dev/null || echo 0)\"; head -30 /Users/macmini1/YOY/HugoDay/workspace/projects/AME/c468-r40-g1.cjs";

const OLD_HUNG = "so it HUNG rather than ran slowly. Usual causes: it is waiting on interactive input";

describe("P3-142 — a filter with no file operand blocks on stdin forever", () => {
  test("detector names the starved grep in the real HugoDay row", () => {
    const got = stdinStarvedFilter(HUGODAY_CMD);
    expect(got).not.toBe(null);
    expect(got.stage).toBe("grep");
    expect(got.text).toContain("grep -c mojibake");
  });

  test("real row: says NO file operand, and never claims it is merely slow", () => {
    const msg = timeoutEvidence("", "", HUGODAY_CMD);
    expect(msg).toContain("`grep -c mojibake` is a text filter started with NO file operand");
    expect(msg).toContain("reads STDIN");
    expect(msg).toContain("zero bytes");
    expect(msg).toContain("</dev/null");
    expect(msg).not.toContain(OLD_HUNG);
    expect(msg).not.toContain("Raising the timeout alone reproduces the same hang.");
    // must NOT be misreported as the P3-129 buffering shape
    expect(msg).not.toContain("4 KB block");
  });

  test("real row: clause (a) no longer offers a bigger timeout", () => {
    const msg = _buildShellTimeoutMessage(HUGODAY_CMD, 1, 120, { stdout: "", stderr: "" });
    expect(msg).not.toContain("re-call with timeout: 300");
    expect(msg).toContain("blocks on stdin forever");
    expect(msg).toContain("</dev/null");
  });

  test("negative controls: an explicit input source keeps the legacy text", () => {
    const cases = [
      "grep -c mojibake /tmp/x.log", // file operand given
      "grep -c mojibake </dev/null", // stdin closed on purpose
      "printf 'a\\n' | grep -c a", // piped stage
      "grep -c a <<< 'text'", // herestring
      "cat /tmp/x.log | wc -l", // piped stage
      'grep -E "alpha|beta" /tmp/x.log', // quoted pipe is not a pipeline
      "head -30 /tmp/x.log", // file operand
      "find /u -name '*x*' | xargs grep -c a", // xargs feeds it
      "echo hi; sed -n 1p /tmp/x.log", // sed with a file
      "cat > /tmp/_b.sh <<'EOS'\ngrep -c a\nEOS\nbash /tmp/_b.sh", // filter is heredoc DATA
    ];
    for (const cmd of cases) {
      expect(stdinStarvedFilter(cmd)).toBe(null);
    }
  });

  test("detector covers substitutions and plain statements, not just line starts", () => {
    expect(stdinStarvedFilter('echo "$(grep -c mojibake)"')).toMatchObject({ stage: "grep" });
    expect(stdinStarvedFilter("ls /tmp; wc -l")).toMatchObject({ stage: "wc" });
    expect(stdinStarvedFilter("sed 's/a/b/'")).toMatchObject({ stage: "sed" });
    expect(stdinStarvedFilter("sed 's/a/b/' /tmp/x.log")).toBe(null);
    expect(stdinStarvedFilter("awk '{print $1}'")).toMatchObject({ stage: "awk" });
    expect(stdinStarvedFilter("sort file.txt | uniq")).toBe(null); // uniq is piped
  });

  test("P3-129 pipe diagnosis is untouched", () => {
    const FAY = "cd /tmp && python3 scripts/deploy_pages.py 2>&1 | tail -5 && echo done";
    expect(bufferingFinalStage(FAY)).toMatchObject({ stage: "tail" });
    const msg = _buildShellTimeoutMessage(FAY, 1, 300, { stdout: "", stderr: "" });
    expect(msg).toContain("swallowed the output");
    expect(msg).not.toContain("re-call with timeout: 300");
    // and a plain long op inside the DEFAULT window still gets the legacy clause (a)
    // [P3-178] at 300s it no longer does — that window has already been spent, see
    // p3-178-timeout-window-not-offered.test.js. 120s is where the legacy advice lives.
    const plain = _buildShellTimeoutMessage("npm install", 1, 120, { stdout: "", stderr: "" });
    expect(plain).toContain("re-call with timeout: 300 (max 600)");
  });

  test("no command / partial output: zero-byte diagnosis does not fire", () => {
    expect(timeoutEvidence(undefined, undefined)).toBe("");
    expect(timeoutEvidence("line 1\nline 2", "", HUGODAY_CMD)).toContain("PARTIAL output captured before the kill");
  });

  // Windows is skipped structurally, not because divergence is unverified: this body
  // drives the shim through `$( )` command substitution and a bare `grep`, and
  // cmd.exe has neither. The child would exit 0 with the literal text, killed
  // stays false, and the assertion below fails by construction — a Windows
  // variant needs a different command, not a re-run of this one.
  test.skipIf(process.platform === "win32")(
    "the mechanism is real: same grep, stdin pipe open → still waiting at the kill",
    async () => {
      const starved = await runUnderTimeout('echo "$(grep -c mojibake)"; echo AFTER');
      expect(starved.killed).toBe(true);
      expect(starved.stdout).toBe(""); // nothing after it ever ran
      const fed = await runUnderTimeout('echo "$(grep -c mojibake /dev/null)"; echo AFTER');
      expect(fed.stdout).toContain("AFTER"); // the same grep with an operand returns
    },
    20000,
  );
});
