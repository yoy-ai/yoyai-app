/**
 * [P3-82 2026-10-29 fleet audit] `fatal: not a git repository` must say WHERE
 * the repos are.
 *
 * Fleet evidence (three-box failure-log, 14h): 8 rows from 3 agents —
 * HugoDay `2026-10-28T21:57:15Z`/`21:57:35Z`, Fay `2026-10-29T00:24:32Z`/
 * `03:23:08Z`, DavidParker `03:47:49Z`/`03:48:07Z`. The P3-11 table already
 * caught the signature, but its advice ("run `git rev-parse --show-toplevel`
 * first and pass the repo root") is circular: David ran exactly that and got
 * the same fatal 18s later. What he could not know is that the agent home and
 * `workspace/` are plain folders while the repos live in `~/YOY/deploy-main`
 * and `~/YOY/source`. So the hint is now measured from disk.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { gitRepoHint, _repoRootOf, _branchOf, _rankRepos } = require("../../runtime/git-repo-suggest.js");
const { shellHint } = require("../../runtime/shell-hints.js");

const FOT = path.resolve(__dirname, "../../tool-handlers/shell-exec-engine-family.js"); // [AME C592] engine moved; guard follows
const SRC = fs.readFileSync(FOT, "utf8");

const REAL_STDERR = "fatal: not a git repository (or any of the parent directories): .git";

function _repo(root, branch = "main", { worktree = false } = {}) {
  fs.mkdirSync(root, { recursive: true });
  if (worktree) {
    const real = path.join(root, "..", `gitdir-${path.basename(root)}`);
    fs.mkdirSync(real, { recursive: true });
    fs.writeFileSync(path.join(real, "HEAD"), `ref: refs/heads/${branch}\n`);
    fs.writeFileSync(path.join(root, ".git"), `gitdir: ${real}\n`);
    return root;
  }
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  return root;
}

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-82-"));
});
afterEach(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("P3-82 not-a-git-repository names the real repos", () => {
  test("real DavidParker row: projects/ is not a repo — name the repos that are", () => {
    // Fleet layout: ~/YOY/<Agent>/workspace/projects/... while the repos are
    // ~/YOY/deploy-main and ~/YOY/source — three levels up, not below.
    const home = path.join(tmp, "YOY", "DavidParker");
    _repo(path.join(home, "workspace", "projects", "yoyai-website"));
    _repo(path.join(tmp, "YOY", "source"), "fix/w290c");
    _repo(path.join(tmp, "YOY", "deploy-main"));
    const where = path.join(home, "workspace", "projects");
    fs.mkdirSync(where, { recursive: true });

    const h = gitRepoHint(`cd ${where} && git log --oneline -5`, REAL_STDERR, where);
    expect(h).toContain("not inside a git work tree");
    expect(h).toContain(path.join("workspace", "projects", "yoyai-website"));
    expect(h).toContain("(fix/w290c)");
    // the circular advice is gone — this is the whole point of the item
    expect(h).not.toMatch(/Run `git rev-parse --show-toplevel` first/);
    expect(h).toMatch(/git -C <repo>/);
  });

  test("the repo the command NAMES wins over the closest repos", () => {
    const home = path.join(tmp, "YOY", "agent");
    for (const near of ["aaa", "bbb", "ccc", "ddd"]) _repo(path.join(home, "workspace", "projects", near));
    _repo(path.join(tmp, "YOY", "source"));
    fs.mkdirSync(path.join(home, "workspace", "projects", "source"), { recursive: true });
    const where = path.join(home, "workspace", "projects", "source");

    const h = gitRepoHint(`cd ${where} 2>/dev/null && git rev-parse --abbrev-ref HEAD`, REAL_STDERR, where);
    expect(h).toContain(path.join("YOY", "source"));
    // ranked first: the named repo beats proximity, the rest are context
    expect(h.indexOf(path.join("YOY", "source"))).toBeLessThan(h.indexOf(path.join("projects", "aaa")));
  });

  test("path IS inside a repo → say the failing call ran elsewhere, not 'no repo'", () => {
    const repo = _repo(path.join(tmp, "work", "yoyai"), "dev");
    const where = path.join(repo, "src", "deep");
    fs.mkdirSync(where, { recursive: true });

    const h = gitRepoHint(`cd ${where} && git status`, REAL_STDERR, where);
    expect(h).toContain("IS inside a git work tree");
    expect(h).toContain("branch dev");
    expect(h).not.toMatch(/no repo exists/);
  });

  test("worktree `.git` file (gitdir:) still yields the branch", () => {
    const root = _repo(path.join(tmp, "wt", "feature"), "feat/x", { worktree: true });
    expect(_branchOf(root)).toBe("feat/x");
    expect(_repoRootOf(path.join(root, "sub"))).toBe(root);
  });

  test("nothing measured → honest 'no repo found', never a fabricated path", () => {
    const where = path.join(tmp, "lonely");
    fs.mkdirSync(where, { recursive: true });

    const h = gitRepoHint(`cd ${where} && git log`, REAL_STDERR, where);
    expect(h).toMatch(/no repo exists in those directories either/);
    expect(h).toMatch(/Decide first whether that folder is meant to be a repo/);
    expect(h).not.toMatch(/\bgit -C <repo>/); // no repo list to point at
  });

  test("remote shell (ssh/wsl) → no local scan, static hint keeps the floor", () => {
    _repo(path.join(tmp, "YOY", "deploy-main"));
    const cmd = 'ssh macmini1@100.97.44.47 "cd ~/YOY && git status"';
    expect(gitRepoHint(cmd, REAL_STDERR, tmp)).toBe("");
    expect(shellHint(REAL_STDERR, "")).toMatch(/show-toplevel|repo root/);
  });

  test("other failures are untouched (no git text → empty)", () => {
    expect(gitRepoHint("ls -la", "Exit code 1 with no stderr.", tmp)).toBe("");
    expect(gitRepoHint("cd /tmp && git status", "", tmp)).toBe("");
  });

  test("wiring: shell_exec prefers the measured hint, keeps the P3-11 fallback", () => {
    expect(SRC).toMatch(/require\("\.\.\/runtime\/git-repo-suggest"\)/);
    const at = SRC.indexOf("const _gitHint = gitRepoHint(");
    expect(at).toBeGreaterThan(-1);
    const after = SRC.slice(at, at + 400);
    expect(after).toMatch(/const _hint = _gitHint \|\| shellHint\(/);
  });

  test("ranking is deterministic and tolerant of regex chars in names", () => {
    const repos = [
      { root: "/x/a/node+api", level: 3 },
      { root: "/x/a/near", level: 0 },
    ];
    const ranked = _rankRepos(repos, "cd /x/a/node+api && git status");
    expect(ranked[0].root).toBe("/x/a/node+api");
  });
});
