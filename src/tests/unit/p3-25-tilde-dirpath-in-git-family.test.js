/**
 * p3-25-tilde-dirpath-in-git-family.test.js — [P3-25 2026-10-27]
 *
 * Fleet evidence (retained window, 2026-10-27, Brian) — 13 rows, all the same call:
 *
 *   git_status failed: spawnSync /bin/sh ENOENT
 *     args: {"dirPath":"~/YOY/source"}
 *   git_log failed: spawnSync /bin/sh ENOENT
 *     args: {"dirPath":"~/YOY/source","count":8}
 *
 * `~/YOY/source` is a real git repo. The failure was pure path handling: the
 * git arms hand dirPath straight to path.resolve(), so "~/YOY/source" resolved
 * to "<cwd>/~/YOY/source" — never a directory. Node then reports a bad `cwd`
 * as an ENOENT on the shell it was about to spawn ("spawnSync /bin/sh ENOENT"),
 * which reads to a model as "git/sh is broken", so it retried the identical
 * call and burned the turn.
 *
 * P3-24 fixed the same class in the code-intel family (edit_file) but its
 * comment wrongly assumed "the git tools have always expanded a leading ~".
 * They never did. read_file / save_file / list_directory do; the git family and
 * run_tests were the remaining gap.
 *
 * Behavioural harness: ToolExecutor.executeTool gates these arms behind
 * security/devMode config, so tests call _caseGitTestsFamily directly (same
 * convention as P1-10 / P2-21 / P3-24). Fixtures live in a scratch git repo
 * under the real home (~/.yoy-p3-25-test-<pid>) so "~/…" is meaningful, and are
 * removed afterwards.
 */

const os = require("os");
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");
const { ToolExecutor } = require("../../tool-executor");

const SCRATCH = path.join(os.homedir(), `.yoy-p3-25-test-${process.pid}`);
const TILDE_SCRATCH = `~/${path.basename(SCRATCH)}`;

function mkExecutor() {
  return new ToolExecutor({ dataDir: path.join(os.tmpdir(), `p3-25-${process.pid}`) });
}

beforeAll(() => {
  fs.mkdirSync(SCRATCH, { recursive: true });
  execSync("git init -q .", { cwd: SCRATCH });
  execSync('git -c user.email=t@t -c user.name=t commit -q --allow-empty -m "p3-25 fixture"', { cwd: SCRATCH });
  fs.writeFileSync(path.join(SCRATCH, "tracked.txt"), "hello\n");
});

afterAll(() => {
  try {
    fs.rmSync(SCRATCH, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("P3-25: git family expands a leading '~' in dirPath", () => {
  test("git_status accepts '~/<repo>' instead of mangling it into <cwd>/~/…", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("git_status", { dirPath: TILDE_SCRATCH });
    expect(out.success).toBe(true);
    expect(typeof out.branch).toBe("string");
    // the untracked fixture file must be visible → we really ran in that repo
    expect(out.untracked.join(" ")).toContain("tracked.txt");
    expect(JSON.stringify(out)).not.toContain("/~/");
  });

  test("git_log accepts '~/<repo>'", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("git_log", { dirPath: TILDE_SCRATCH, count: 5 });
    expect(out.success).toBe(true);
    const text = JSON.stringify(out);
    expect(text).toContain("p3-25 fixture");
    expect(text).not.toContain("/~/");
  });

  test("git_diff accepts '~/<repo>'", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("git_diff", { dirPath: TILDE_SCRATCH, staged: false });
    expect(out.success).toBe(true);
    expect(JSON.stringify(out)).not.toContain("/~/");
  });

  test("'path' is expanded as well (not just dirPath)", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("git_status", { path: TILDE_SCRATCH });
    expect(out.success).toBe(true);
    expect(JSON.stringify(out)).not.toContain("/~/");
  });

  test("run_tests resolves '~/<repo>' to the expanded directory (no <cwd>/~/… )", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("run_tests", { dirPath: `${TILDE_SCRATCH}/nope`, framework: "npm" });
    expect(out.success).toBe(false);
    expect(out.error).toContain(SCRATCH); // expanded home path is reported …
    expect(out.error).not.toContain("/~/"); // … never the mangled relative one
  });

  test("absolute and ~user paths are left untouched (no home guessing)", async () => {
    const ex = mkExecutor();
    const abs = await ex._caseGitTestsFamily("git_status", { dirPath: SCRATCH });
    expect(abs.success).toBe(true);

    const other = await ex._caseGitTestsFamily("git_status", { dirPath: "~definitely-not-a-user/x" });
    expect(other.success).toBe(false);
    expect(other.error).toContain("~definitely-not-a-user");
  });

  test("missing '~/…' dir reports an actionable cwd error, never a bare ENOENT", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("git_status", { dirPath: "~/.yoy-p3-25-does-not-exist" });
    expect(out.success).toBe(false);
    expect(out.error).toContain("working directory does not exist");
    expect(out.error).toContain(path.join(os.homedir(), ".yoy-p3-25-does-not-exist"));
    expect(JSON.stringify(out)).not.toContain("/~/");
  });

  test("omitted dirPath still defaults to process.cwd() (no behaviour change)", async () => {
    const ex = mkExecutor();
    const out = await ex._caseGitTestsFamily("git_status", {});
    // cwd is the repo itself when run from a worktree; either way it must be a
    // real directory answer, not a path-shaped error.
    expect(out).toHaveProperty("success");
    if (out.success) expect(Array.isArray(out.staged)).toBe(true);
    else expect(out.error).toContain("working directory does not exist");
  });
});
