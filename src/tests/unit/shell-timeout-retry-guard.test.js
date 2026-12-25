// [guard-drift re-anchor 2026-12-23 — fix/rootcause-exec-env-1223] src/tool-handlers/shell-exec-engine-family.js touched (exec-env failure classes blocked); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * shell-timeout-retry-guard.test.js — P2-4 fleet timeout-loop class fix
 *
 * Fleet data (2026-10-24, 5h window): 57 shell_exec timeouts, dominated by
 * agents re-running IDENTICAL full-disk scans for targets that do not exist
 * (one mini agent retried `find ~ -name ame2` 27 times; ame2 exists nowhere).
 * The 120s kill is correct — the missing piece was the feedback loop:
 *   1. the timeout message never taught mdfind / not-found-is-an-answer
 *   2. identical retries were indistinguishable from first attempts
 *   3. list_directory rejected "~" (fs does not expand it) — 16 ENOENT/5h
 */

const path = require("path");
const fs = require("fs");
const { mkTmpDir } = require("../helpers/tmp-dir.js");
const {
  applyFileOpsMixin,
  _normalizeTimedCmd,
  _noteShellTimeout,
  _buildShellTimeoutMessage,
} = require("../../tool-handlers/file-ops-tools");
const { ToolExecutor } = require("../../tool-executor");

describe("shell timeout retry guard (P2-4)", () => {
  test("_noteShellTimeout: escalation only on repeated identical command", () => {
    const cmd = "find ~ -maxdepth 6 -type d -name 'ame2' 2>/dev/null | head -5";
    const first = _noteShellTimeout(cmd);
    expect(first).toBeGreaterThanOrEqual(1);
    const msg1 = _buildShellTimeoutMessage(cmd, first, 120);
    expect(msg1).not.toContain("EXACT command");
    expect(msg1).toContain("mdfind");
    expect(msg1).toContain("NOT-FOUND");

    _noteShellTimeout(cmd);
    const nth = _noteShellTimeout(cmd);
    const msg3 = _buildShellTimeoutMessage(cmd, nth, 120);
    expect(msg3).toContain(`timed out ${nth} times`);
    expect(msg3).toContain("DO NOT retry it unchanged");

    // whitespace/normalization: same command with different spacing = same key
    const a = _normalizeTimedCmd("ls   -la\n/tmp");
    const b = _normalizeTimedCmd("  ls -la /tmp ");
    expect(a).toBe(b);
  });

  test("_normalizeTimedCmd: empty and non-string inputs survive", () => {
    expect(_normalizeTimedCmd(undefined)).toBe("");
    expect(_normalizeTimedCmd(null)).toBe("");
    expect(_normalizeTimedCmd(12345)).toBe("12345");
  });

  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): unix shell semantics — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
    "list_directory expands ~ instead of ENOENT (16 fleet hits/5h)",
    async () => {
      // HERMETIC (2026-10-25): the old assertion was `items.some(i => i.name === "YOY")`,
      // true only on a machine whose home holds a YOY dir — on CI HOME is
      // /home/runner and it failed. Point HOME at a temp dir with a known marker
      // instead: that proves ~ maps to the CURRENT home (the real contract) rather
      // than to one hardcoded path.
      const tmpHome = mkTmpDir("p24-tilde-home-");
      fs.mkdirSync(path.join(tmpHome, "YOY-marker"), { recursive: true });
      const hadHome = "HOME" in process.env;
      const realHome = process.env.HOME;
      process.env.HOME = tmpHome; // os.homedir() reads $HOME on POSIX
      try {
        const ex = new ToolExecutor({ dataDir: path.join(tmpHome, "p24-tilde-smoke") });
        const r = await ex._caseFilesMemoryFamily("list_directory", { path: "~" });
        expect(r.success).toBe(true);
        expect(r.path).toBe(tmpHome);
        expect(Array.isArray(r.items)).toBe(true);
        expect(r.items.some((i) => i.name === "YOY-marker")).toBe(true);
        const r2 = await ex._caseFilesMemoryFamily("list_directory", { path: "~/" });
        expect(r2.success).toBe(true);
      } finally {
        if (hadHome) process.env.HOME = realHome;
        else delete process.env.HOME;
        fs.rmSync(tmpHome, { recursive: true, force: true });
      }
    },
  );

  test("source guard: SIGTERM branch uses the detector (not the old static string)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), "utf8"); // [AME C592] SIGTERM detector branch moved; guard follows
    expect(src).toContain("_noteShellTimeout(command)");
    expect(src).toContain("_buildShellTimeoutMessage(command, _nthTimeout");
    expect(src).not.toContain(
      "FIX: (a) for long ops (npm install/test, builds, downloads) re-call with timeout: 300 (max 600); (b) or background it: nohup <cmd> > /tmp/task.log 2>&1 & then poll with tail -5 /tmp/task.log; (c) split into smaller steps.`",
    );
  });
});
