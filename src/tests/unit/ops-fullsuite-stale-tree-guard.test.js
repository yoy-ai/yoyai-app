// ops-fullsuite-stale-tree-guard.test.js — the full-suite runner must refuse to lie.
//
// WHY (2026-11-24, row full-suite-red-is-stale-tree-not-main):
// scripts/fullsuite.sh shipped in #4544 with the stale-tree precondition, but nothing
// TESTED it. An unguarded guard is a comment. On 2026-11-24 the full suite was run from
// ~/YOY/source (HEAD behind origin/main) and reported 8 reds that were an artefact of the
// tree; a clean worktree @origin/main was 8/8 green (51 tests). A suite verdict taken on a
// tree that is not origin/main is not a verdict on main — so the runner must exit non-zero
// AND print both SHAs before a single test executes.
//
// Contract asserted here (real process, real git, no mocks of the code under test):
//   HEAD != origin/main            -> exit 3, stdout has "STALE TREE" + BOTH full 40-char SHAs, vitest never invoked
//   HEAD == origin/main            -> exit 0, FULLSUITE_START + FULLSUITE_GREEN
//   YOY_FULLSUITE_ALLOW_STALE=1    -> runs anyway, loudly stamped MAYBE-STALE (non-authoritative)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SCRIPT = path.join(ROOT, "scripts/fullsuite.sh");

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "guard-test",
  GIT_AUTHOR_EMAIL: "guard@test.local",
  GIT_COMMITTER_NAME: "guard-test",
  GIT_COMMITTER_EMAIL: "guard@test.local",
  GIT_CONFIG_NOSYSTEM: "1",
};

let tmp;

const git = (args, cwd) => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

// Builds a throwaway repo: HEAD = second commit, origin/main ref = first commit (or HEAD).
function makeRepo({ stale }) {
  const dir = fs.mkdtempSync(path.join(tmp, "repo-"));
  git(["init", "-q", "--initial-branch=main"], dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(["add", "-A"], dir);
  git(["commit", "-qm", "c1"], dir);
  const first = git(["rev-parse", "HEAD"], dir);

  fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
  git(["commit", "-qam", "c2"], dir);
  const head = git(["rev-parse", "HEAD"], dir);

  const mainSha = stale ? first : head;
  git(["update-ref", "refs/remotes/origin/main", mainSha], dir);
  return { dir, head, mainSha };
}

// Fake `npx` on PATH: records invocation, exits 0. Proves whether vitest was reached.
function makeFakeNpx() {
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const marker = path.join(tmp, "npx-called");
  const fake = path.join(bin, "npx");
  fs.writeFileSync(fake, `#!/usr/bin/env bash\necho invoked >> "${marker}"\nexit 0\n`, {
    mode: 0o755,
  });
  return { bin, marker, called: () => fs.existsSync(marker) };
}

function run(cwd, extraEnv = {}) {
  const { bin, marker, called } = makeFakeNpx();
  const res = spawnSync("bash", [SCRIPT], {
    cwd,
    env: { ...GIT_ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...extraEnv },
    encoding: "utf8",
  });
  return { ...res, called, marker };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fullsuite-guard-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("fullsuite.sh stale-tree guard", () => {
  it("exists and is the sanctioned runner", () => {
    expect(fs.existsSync(SCRIPT)).toBe(true);
    const src = fs.readFileSync(SCRIPT, "utf8");
    expect(src).toContain("git rev-parse origin/main");
    expect(src).toContain("exit 3");
  });

  it("HEAD != origin/main => exit non-zero, prints BOTH full SHAs, runs ZERO tests", () => {
    const { dir, head, mainSha } = makeRepo({ stale: true });
    const res = run(dir);

    expect(res.status).not.toBe(0);
    expect(res.status).toBe(3);

    const out = `${res.stdout}${res.stderr}`;
    expect(out).toContain("STALE TREE");
    // both full 40-char SHAs must be printed — a short-only message cannot be audited
    expect(out).toContain(head);
    expect(out).toContain(mainSha);
    expect(head).toHaveLength(40);
    expect(mainSha).toHaveLength(40);

    // the whole point: no verdict was produced
    expect(res.called()).toBe(false);
    expect(out).not.toContain("FULLSUITE_GREEN");
    expect(out).not.toContain("FULLSUITE_RED");
  });

  it("HEAD == origin/main => runs and stamps FULLSUITE_GREEN", () => {
    const { dir, head } = makeRepo({ stale: false });
    const res = run(dir);

    expect(res.status).toBe(0);
    const out = `${res.stdout}${res.stderr}`;
    expect(out).toContain(`FULLSUITE_START @${head.slice(0, 9)}`);
    expect(out).toContain("FULLSUITE_GREEN");
    expect(out).not.toContain("STALE TREE");
    expect(res.called()).toBe(true);
  });

  it("YOY_FULLSUITE_ALLOW_STALE=1 => runs but stamps MAYBE-STALE (non-authoritative)", () => {
    const { dir, head, mainSha } = makeRepo({ stale: true });
    const res = run(dir, { YOY_FULLSUITE_ALLOW_STALE: "1" });

    expect(res.status).toBe(0);
    const out = `${res.stdout}${res.stderr}`;
    expect(out).toContain("MAYBE-STALE");
    expect(out).toContain(head.slice(0, 9));
    expect(out).toContain(mainSha.slice(0, 9));
    expect(out).toContain("(MAYBE-STALE)"); // the verdict stamp itself is disqualified
    expect(res.called()).toBe(true);
  });
});
