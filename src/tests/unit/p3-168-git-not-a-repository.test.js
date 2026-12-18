/**
 * P3-168 — `fatal: not a git repository (or any of the parent directories): .git`.
 *
 * Evidence (1,200 mirrored failure rows, 6 agents, 2026-10-27..11-01): 26 rows
 * from 3 agents (david 13, HugoDay 7, Fay 6). 10 got the P3-79 three-way
 * "fix THAT step" menu and answered it by guessing another path inside the same
 * tree (david tried …/projects/source, …/missions/m-chatlink-rnd-20261024 then
 * …/projects — all fail identically, because git had already walked every
 * ancestor); 4 got the provably false `;` claim (git's stderr arrived intact);
 * 5 got no hint at all.
 *
 * Contract under test:
 *  1. the cwd form says git searched that directory AND every parent, and stops
 *     the "try another path in the same tree" loop with one measurement;
 *  2. an `&&`-joined `cd` is reported as proof the directory exists; a `;` / `||`
 *     join is NOT claimed as proof;
 *  3. the named-path form (`: '<path>'`) is diagnosed as GIT_DIR/--git-dir, not
 *     as a cwd problem;
 *  4. the `;` and `&&` shape claims are withdrawn (the command ran);
 *  5. nothing fires on any other failure, or on Windows.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "git-repo.js");
const { shellPreflightHints } = require(SRC);
const { _gitRepoHint, _gitCwdBefore } = require(MOD);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const CHAIN_CLAIM = /in a `&&` chain, ANY failing step/;
const CHAIN_MENU = /Fix THAT step \(a missing file, a directory that is not a git repo/;
const SEARCHED_ALL = /AND every parent directory up to/;
const MEASURE = /-maxdepth 4 -name \.git -print/;

const NOT_REPO = "fatal: not a git repository (or any of the parent directories): .git";

/** Fay 2026-10-31T17:10:31Z — verbatim from the failure log. */
const FAY_AMP =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter && git log --oneline -5 && git status --short | head -10";
/** david 2026-10-27T12:22:33Z — verbatim (cd fallback joined by `||`, then `;`). */
const DAVID_OR =
  'cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/projects/source 2>/dev/null || cd /Users/andyliteco.com.au/YOY/source; pwd; echo "--- HEAD ---"; git rev-parse --short HEAD; echo "--- BRANCH ---"; git branch --show-current';
/** david 2026-10-29T03:47:49Z — verbatim (a `;` chain whose LAST cd is `&&`). */
const DAVID_SEMI_AMP =
  'cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024 && ls -t evidence/ 2>/dev/null | head -10; echo "=== git ==="; cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/projects 2>/dev/null && git log --oneline -5';

describe("P3-168 — `fatal: not a git repository` names the directory git searched", () => {
  test("G1: Fay's `&&` row says the directory EXISTS and is not versioned", () => {
    const h = hints(FAY_AMP, `${NOT_REPO}\nExit code 128 with no stderr.`);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    const [mine] = h;
    assert.match(mine, SEARCHED_ALL, "must state git walked every ancestor");
    assert.match(mine, /EXISTS — it is simply not versioned/, "must prove the dir exists via `&&`");
    assert.match(mine, MEASURE, "must hand over the one measurement");
    assert.match(mine, /\$HOME\/YOY\/source/, "must keep the fleet convention");
    assert.match(mine, /Do NOT re-send with another path from the same tree/);
    assert.doesNotMatch(mine, CHAIN_CLAIM);
    assert.doesNotMatch(mine, CHAIN_MENU);
    assert.doesNotMatch(mine, SEMI_CLAIM);
  });

  test("G2: david's `||`+`;` row is NOT told the cd succeeded", () => {
    const mine = _gitRepoHint(DAVID_OR, NOT_REPO);
    assert.ok(mine, "must fire");
    assert.strictEqual(mine.kind, "git-not-a-repo-cwd");
    assert.match(mine.text, /joined by `;`/, "the first separator after the cd is `;`");
    assert.match(mine.text, /may never have completed/);
    assert.doesNotMatch(mine.text, /EXISTS — it is simply not versioned/);
    assert.match(mine.text, /`ls -d \/Users\/andyliteco\.com\.au\/YOY\/source`/, "must ask for the existence check");
  });

  test("G3: a `;` chain whose last cd is `&&` uses the LAST cd and reads `&&`", () => {
    const parsed = _gitCwdBefore(DAVID_SEMI_AMP);
    assert.strictEqual(parsed.dir, "/Users/andyliteco.com.au/YOY/DavidParker/workspace/projects");
    assert.strictEqual(parsed.sep, "&&");
    const mine = _gitRepoHint(DAVID_SEMI_AMP, NOT_REPO);
    assert.match(mine.text, /EXISTS — it is simply not versioned/);
  });

  test("G4: no `cd` at all → the agent's own working directory, and $PWD in the measurement", () => {
    const mine = _gitRepoHint("git status --porcelain=v1", NOT_REPO);
    assert.match(mine.text, /no `cd` preceded the git call/);
    assert.match(mine.text, /find \$PWD -maxdepth 4/);
  });

  test("G5: the named-path spelling is GIT_DIR / --git-dir, not a cwd problem", () => {
    const mine = _gitRepoHint("git --git-dir=/tmp/nope/.git status", "fatal: not a git repository: '/tmp/nope/.git'");
    assert.strictEqual(mine.kind, "git-not-a-repo-named-path");
    assert.match(mine.text, /GIT_DIR/);
    assert.match(mine.text, /env -u GIT_DIR -u GIT_WORK_TREE/);
    assert.doesNotMatch(mine.text, SEARCHED_ALL, "the named form must not send it hunting the tree");
  });

  test("G6: `exit 128` with the fatal line in `Last output` still fires", () => {
    const tail = `Exit code 128 with no stderr. Last output: ${NOT_REPO} ---GITROOT--- ${NOT_REPO}`;
    const h = hints("cd /tmp/mission && git status --short 2>&1 | head -20", tail);
    assert.strictEqual(h.length, 1, JSON.stringify(h));
    assert.match(h[0], SEARCHED_ALL);
  });
});

describe("P3-168 — negative controls (one-way: never out-shout a real cause)", () => {
  test("N1: the `git_status` tool line without git's stderr is not this bug", () => {
    assert.strictEqual(_gitRepoHint("/Users/x", "git_status failed: Command failed: git status --porcelain=v1"), null);
  });

  test("N2: another git fatal (unknown revision) is untouched", () => {
    assert.strictEqual(_gitRepoHint("cd /tmp && git show nope", "fatal: ambiguous argument 'nope'"), null);
  });

  test("N3: non-string inputs never throw", () => {
    assert.strictEqual(_gitRepoHint(null, NOT_REPO), null);
    assert.strictEqual(_gitRepoHint("git status", undefined), null);
  });

  test("N4: Windows keeps the PowerShell branch — no git hint there", () => {
    const h = shellPreflightHints(FAY_AMP, { platform: "win32" }, fail(FAY_AMP, NOT_REPO));
    assert.ok(!h.some((x) => SEARCHED_ALL.test(x)), JSON.stringify(h));
  });

  test("N5: a remote (ssh) row keeps the diagnosis but drops the local fleet path", () => {
    const mine = _gitRepoHint('ssh mac-mini "cd ~/YOY/source && git status"', NOT_REPO);
    assert.ok(mine, "the fact is still true on the far side");
    assert.doesNotMatch(mine.text, /\$HOME\/YOY\/source/, "far-side $HOME is a different machine");
  });
});
