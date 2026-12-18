/**
 * P3-188 — `git_commit` timeout must report measured repo state, not a bare
 * `spawnSync /bin/sh ETIMEDOUT`.
 *
 * Fleet row that opened this: Brian 2026-11-02T01:28:31Z, `git_commit` on
 * ~/YOY/repos/windows returned the bare string with no hint and no state.
 *
 * MEASURED (reproduction in a throwaway repo with a lint-staged-shaped
 * pre-commit hook: `git stash push -m backup; sleep 20; git stash pop`):
 *   at the instant the tool returned the timeout, HEAD was UNMOVED and
 *   `git status --porcelain` was EMPTY while `git stash list` held 1 entry —
 *   i.e. the model's work looked deleted, and the hook that outlived the kill
 *   restored it 4 seconds later. That is the state these tests pin.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

const {
  GIT_COMMIT_CAP_MS,
  isGitCommitTimeoutError,
  describeGitCommitTimeout,
  probeGitCommitState,
} = require("../../runtime/git-commit-timeout-state");

const REPO = path.join(__dirname, "..", "..");
const MIXIN = path.join(REPO, "tool-handlers", "executor-tail-family.js");

function _tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "p3-188-"));
}

describe("P3-188 git_commit timeout → measured state", () => {
  describe("isGitCommitTimeoutError", () => {
    test("recognises the shape the arm actually produced in the fleet", () => {
      expect(isGitCommitTimeoutError("git_commit failed: spawnSync /bin/sh ETIMEDOUT")).toBe(true);
      expect(isGitCommitTimeoutError("Command failed: git commit -m x\nkilled")).toBe(true);
      expect(isGitCommitTimeoutError("spawnSync /bin/sh SIGTERM")).toBe(true);
    });

    test("stays out of every other git failure", () => {
      expect(isGitCommitTimeoutError("git_commit failed: Command failed: git commit -m x\nnothing to commit")).toBe(
        false,
      );
      expect(
        isGitCommitTimeoutError("git_commit failed: Command failed: git commit\nfatal: not a git repository"),
      ).toBe(false);
      expect(isGitCommitTimeoutError("message is required")).toBe(false);
      expect(isGitCommitTimeoutError("")).toBe(false);
      expect(isGitCommitTimeoutError(null)).toBe(false);
    });
  });

  describe("probeGitCommitState (read-only, real repo)", () => {
    let dir;
    beforeAll(() => {
      dir = _tmpDir();
      execSync("git init -q . && git config user.email t@t && git config user.name t", { cwd: dir });
      fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
      fs.writeFileSync(path.join(dir, "b.txt"), "one\n");
      execSync("git add -A && git commit -qm init", { cwd: dir });
      fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
      execSync("git add a.txt", { cwd: dir });
      fs.writeFileSync(path.join(dir, "b.txt"), "one\ndirty\n");
    });
    afterAll(() => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_e) {
        /* best effort */
      }
    });

    test("counts staged / unstaged / untracked and reads HEAD", () => {
      const s = probeGitCommitState(dir);
      expect(s.head).toMatch(/^[a-f0-9]{40}$/);
      expect(s.staged).toBe(1);
      expect(s.unstaged).toBe(1);
      expect(s.untracked).toBe(0);
      expect(s.stash).toBe(0);
      expect(s.indexLock).toBe(false);
    });

    test("never throws on a directory that is not a git repo", () => {
      const junk = _tmpDir();
      const s = probeGitCommitState(junk);
      expect(s.head).toBe(null);
      expect(s.staged).toBe(null);
      fs.rmSync(junk, { recursive: true, force: true });
    });
  });

  describe("describeGitCommitTimeout", () => {
    const base = {
      dir: "/tmp/repo",
      originalError: "git_commit failed: spawnSync /bin/sh ETIMEDOUT",
      elapsedMs: 15004,
    };

    test("HEAD unmoved + clean tree + stash ⇒ says the hook parked the work", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
        state: {
          head: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
          staged: 0,
          unstaged: 0,
          untracked: 0,
          stash: 1,
          newestStash: { ref: "stash@{0}", subject: "On main: lint-staged backup" },
          indexLock: false,
        },
      });
      expect(msg).toContain("15s cap");
      expect(msg).toContain("still 4625da9");
      expect(msg).toContain("the commit did NOT land");
      expect(msg).toContain("stash@{0}");
      expect(msg).toContain("lint-staged backup");
      expect(msg).toContain("BACKUP, not lost work");
      // the two facts a bare message hid
      expect(msg).toContain("NOT git");
      expect(msg).toContain("detached");
      // do not race the live hook, do not blind-retry
      expect(msg).toContain("do not `git stash pop`");
      expect(msg).toContain("do not re-send git_commit unchanged");
      // the route that DOES accept a timeout
      expect(msg).toContain('shell_exec { command: "git commit -m');
      expect(msg).toContain("timeout: 300");
      // fidelity: the raw error is still present for telemetry
      expect(msg).toContain("spawnSync /bin/sh ETIMEDOUT");
    });

    test("HEAD moved ⇒ says the commit DID land and forbids a repeat", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
        state: {
          head: "9a1b2c3d4e5f60718293a4b5c6d7e8f901234567",
          staged: 0,
          unstaged: 0,
          untracked: 0,
          stash: 0,
          newestStash: null,
          indexLock: false,
        },
      });
      expect(msg).toContain("4625da9 → 9a1b2c3");
      expect(msg).toContain("the commit DID land");
      expect(msg).toContain("duplicate");
      expect(msg).not.toContain("BACKUP, not lost work");
    });

    test("first commit (no HEAD before) ⇒ landed, not lost", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: null,
        state: {
          head: "9a1b2c3d4e5f60718293a4b5c6d7e8f901234567",
          staged: 0,
          unstaged: 0,
          untracked: 0,
          stash: 0,
          newestStash: null,
          indexLock: false,
        },
      });
      expect(msg).toContain("the commit DID land");
      expect(msg).toContain("first commit");
    });

    test("changes still in the tree ⇒ says they are intact, no stash story", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
        state: {
          head: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
          staged: 3,
          unstaged: 2,
          untracked: 1,
          stash: 0,
          newestStash: null,
          indexLock: false,
        },
      });
      expect(msg).toContain("3 staged / 2 unstaged / 1 untracked");
      expect(msg).toContain("`git stash list` is empty");
      expect(msg).not.toContain("BACKUP, not lost work");
    });

    test("leftover index.lock ⇒ names it and says do not delete it yet", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
        state: {
          head: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
          staged: 1,
          unstaged: 0,
          untracked: 0,
          stash: 0,
          newestStash: null,
          indexLock: true,
        },
      });
      expect(msg).toContain(".git/index.lock");
      expect(msg).toContain("Unable to create index.lock");
    });

    test("HEAD unreadable before ⇒ reports UNKNOWN instead of guessing a verdict", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: undefined,
        state: {
          head: "4625da9437f4c0a75d2d3ee9f2a927121d299c14",
          staged: null,
          unstaged: null,
          untracked: null,
          stash: null,
          newestStash: null,
          indexLock: null,
        },
      });
      expect(msg).toContain("UNKNOWN");
      expect(msg).not.toContain("the commit did NOT land");
      expect(msg).toContain("could not be read");
    });

    test("never asserts a state it did not measure", () => {
      const msg = describeGitCommitTimeout({
        ...base,
        headBefore: null,
        state: {
          head: null,
          staged: null,
          unstaged: null,
          untracked: null,
          stash: null,
          newestStash: null,
          indexLock: null,
        },
      });
      expect(msg).toContain("UNKNOWN");
      expect(msg).toContain("could not be read");
      expect(msg).not.toContain("still null");
    });
  });

  describe("wiring contract", () => {
    test("the cap in the message is the cap in the verbatim arm (cannot drift)", () => {
      const arm = fs.readFileSync(MIXIN, "utf8");
      // the arm is untouched: r44 G1 keeps it byte-identical to the .bak zone
      expect(arm).toContain(
        'execSync("git commit -m " + JSON.stringify(message), { cwd: resolved, encoding: "utf8", timeout: 15000 });',
      );
      expect(GIT_COMMIT_CAP_MS).toBe(15000);
    });

    test("git_commit is wrapped AFTER the arm and other git tools pass straight through", async () => {
      const { applyExecutorTailFamily } = require("../../tool-handlers/executor-tail-family");
      class Fake {}
      applyExecutorTailFamily(Fake, {});
      const proto = Fake.prototype;
      expect(typeof proto._caseGitTestsFamily).toBe("function");
      expect(proto._caseGitTestsFamily.__p3_188).toBe(true);
      // applying the mixin twice must not stack wrappers
      applyExecutorTailFamily(Fake, {});
      expect(proto._caseGitTestsFamily.__p3_188).toBe(true);

      // a non-timeout git_commit failure is returned byte-identical
      const dir = _tmpDir();
      try {
        execSync("git init -q . && git config user.email t@t && git config user.name t", { cwd: dir });
        const res = await proto._caseGitTestsFamily.call(Object.create(proto), "git_commit", {
          dirPath: dir,
          message: "nothing here",
          addAll: false,
        });
        expect(res.success).toBe(false);
        expect(res.error.startsWith("git_commit failed: ")).toBe(true);
        expect(res.error).not.toContain("MEASURED STATE");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
