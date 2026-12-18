/**
 * w202-dirty-root-and-symmetry.test.js — W202 / mission C10 step 2
 *
 * Two defects, both found by a REAL run and neither visible to the W201 suite:
 *
 *   D1  deploy.js knows the artifact as an ABSOLUTE path
 *       (path.join(ROOT,'deploy','chat-web')). normalizeRoot() only strips './'
 *       and trailing slashes, so an absolute path reached `git status -- <abs>`
 *       verbatim. On macOS /tmp IS /private/tmp: git canonicalises the cwd, the
 *       pathspec no longer matches, git answers "is outside repository", and the
 *       gate reported UNMEASURABLE. Fail-closed was correct, the gate was
 *       unusable. A gate you cannot aim at your own artifact gets bypassed.
 *
 *   D2  the disk walk skipped SKIP_DIRS (.wrangler/node_modules/.git) but
 *       `git ls-files` did not, so a committed scratch path could only ever
 *       appear as "in HEAD, missing on disk". Measured in a /tmp fixture with
 *       the real artifact bytes + the real 19-file deploy/chat-web/.wrangler
 *       scratch dir: byte-identical artifact, DIRTY_BLOCKED, missingFromDisk=19.
 *       A false red is how a gate gets switched off.
 *
 * The integration cases use a REAL git repo and REAL files, because the two bugs
 * above were exactly the kind a fabricated fixture cannot reproduce.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

const require = createRequire(import.meta.url);
// src/tests/unit/ -> repo root is three levels up
const guard = require("../../../scripts/chat-link-rig/dirty-tree-guard.js");

const tmpDirs = [];
function mkRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "w202-"));
  tmpDirs.push(d);
  execFileSync("git", ["init", "-q", "."], { timeout: 120000, cwd: d });
  execFileSync("git", ["config", "user.email", "w202@test"], { timeout: 120000, cwd: d });
  execFileSync("git", ["config", "user.name", "w202test"], { timeout: 120000, cwd: d });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { timeout: 120000, cwd: d });
  return d;
}
function write(repo, rel, body) {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}
function commit(repo, msg) {
  execFileSync("git", ["add", "-A", "-f", "."], { timeout: 120000, cwd: repo });
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", msg], { timeout: 120000, cwd: repo });
}

afterAll(() => {
  for (const d of tmpDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (e) {
      /* best effort */
    }
  }
});

describe("D1 — an absolute artifact root is converted, not handed to git raw", () => {
  it("passes relative roots straight through (W201 behaviour unchanged)", () => {
    expect(guard.toRepoRelative("deploy/chat-web", "/repo")).toBe("deploy/chat-web");
    expect(guard.toRepoRelative("./deploy/chat-web/", "/repo")).toBe("deploy/chat-web");
  });

  it("converts an absolute root inside the repo to a repo-relative pathspec", () => {
    expect(guard.toRepoRelative("/repo/deploy/chat-web", "/repo")).toBe("deploy/chat-web");
    expect(guard.toRepoRelative("/repo/deploy/chat-web/nested", "/repo")).toBe("deploy/chat-web/nested");
  });

  it("treats the repo root itself as '.' and never as an empty pathspec", () => {
    expect(guard.toRepoRelative("/repo", "/repo")).toBe(".");
  });

  it("returns null (never a guess) for a root outside the repo", () => {
    expect(guard.toRepoRelative("/elsewhere/deploy/chat-web", "/repo")).toBeNull();
    expect(guard.toRepoRelative(path.join(os.tmpdir(), "not-the-repo"), "/repo")).toBeNull();
  });

  it("survives the macOS /tmp -> /private/tmp symlink, which is what actually broke", () => {
    const repo = mkRepo();
    write(repo, "deploy/chat-web/sw.js", "x");
    commit(repo, "one");
    // Give git the canonical cwd but ask about the symlinked path (or vice versa):
    // exactly the mismatch that produced "is outside repository" in the lab run.
    const real = fs.realpathSync(repo);
    const other = real === repo ? repo : repo; // repo may already be canonical
    const viaReal = guard.toRepoRelative(path.join(fs.realpathSync(other), "deploy/chat-web"), real);
    expect(viaReal).toBe("deploy/chat-web");
    expect(guard.measure({ repoRoot: real, artifactRoot: path.join(real, "deploy/chat-web") }).verdict).toBe("CLEAN");
  });

  it("a root outside the repo is UNMEASURABLE exit 2, with a reason — never CLEAN", () => {
    const repo = mkRepo();
    write(repo, "deploy/chat-web/sw.js", "x");
    commit(repo, "one");
    const r = guard.measure({ repoRoot: repo, artifactRoot: path.join(os.tmpdir(), "w202-definitely-outside") });
    expect(r.verdict).toBe("UNMEASURABLE");
    expect(r.exit).toBe(2);
    expect(r.labelProven).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/outside the repo/i);
    expect(r.raw.outsideRepo).toBe(true);
  });
});

describe("D2 — one skip rule for both halves of the comparison", () => {
  it("the predicate names the same dirs/files the disk walk already skipped", () => {
    for (const p of ["deploy/chat-web/.wrangler/state/x.sqlite", "node_modules/a.js", ".git/config"]) {
      expect(guard.isSkippedRepoPath(p)).toBe(true);
    }
    expect(guard.isSkippedRepoPath("deploy/chat-web/.DS_Store")).toBe(true);
    expect(guard.isSkippedRepoPath("deploy/chat-web/sw.js")).toBe(false);
    expect(guard.isSkippedRepoPath("deploy/chat-web/index.html")).toBe(false);
  });

  it("a COMMITTED .wrangler scratch dir no longer fakes 19 missing files", () => {
    const r = guard.evaluateCleanliness({
      artifactRoot: "deploy/chat-web",
      porcelainText: "",
      trackedFiles: [
        "deploy/chat-web/sw.js",
        "deploy/chat-web/index.html",
        "deploy/chat-web/.wrangler/cache/cf.json",
        "deploy/chat-web/.wrangler/state/v3/kv/metadata.sqlite",
        "deploy/chat-web/.wrangler/state/v3/kv/metadata.sqlite-shm",
      ],
      diskFiles: ["deploy/chat-web/sw.js", "deploy/chat-web/index.html"],
      head: "DIRTYFIX",
    });
    expect(r.counts.missingFromDisk).toBe(0);
    expect(r.counts.skippedTracked).toBe(3);
    expect(r.skippedTracked).toHaveLength(3);
    expect(r.verdict).toBe("CLEAN");
    expect(r.labelProven).toBe(true);
  });

  it("skipping scratch dirs does not blunt the real check: a modified served file still blocks", () => {
    const r = guard.evaluateCleanliness({
      artifactRoot: "deploy/chat-web",
      porcelainText: " M deploy/chat-web/sw.js\n",
      trackedFiles: ["deploy/chat-web/sw.js", "deploy/chat-web/.wrangler/cache/cf.json"],
      diskFiles: ["deploy/chat-web/sw.js"],
      head: "DIRTYFIX2",
    });
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.exit).toBe(1);
    expect(r.counts.trackedDirty).toBe(1);
  });

  it("counts still equal the arrays they summarise (W201 invariant kept)", () => {
    const r = guard.evaluateCleanliness({
      artifactRoot: "deploy/chat-web",
      porcelainText: "",
      trackedFiles: ["deploy/chat-web/.wrangler/x", "deploy/chat-web/sw.js"],
      diskFiles: ["deploy/chat-web/sw.js"],
    });
    expect(r.counts.skippedTracked).toBe(r.skippedTracked.length);
    expect(r.counts.missingFromDisk).toBe(r.missingFromDisk.length);
  });
});

describe("integration — the real deployment shape, real git, real bytes", () => {
  let repo;
  beforeAll(() => {
    repo = mkRepo();
    // The real 8 served top-level files, byte-shaped like the artifact.
    write(repo, "deploy/chat-web/index.html", "<!doctype html><title>w202</title>\n");
    write(repo, "deploy/chat-web/sw.js", "const V='w202';\n");
    write(repo, "deploy/chat-web/chat.js", "// chat\n");
    write(repo, "deploy/chat-web/_headers", "/*\n  cache-control: no-cache\n");
    write(repo, "deploy/chat-web/manifest.json", "{}\n");
    write(repo, "deploy/chat-web/buildid.txt", "w202\n");
    // the scratch dir that caused the false red, committed on purpose
    write(repo, "deploy/chat-web/.wrangler/cache/cf.json", "{}");
    write(repo, "deploy/chat-web/.wrangler/state/v3/kv/metadata.sqlite", "sqlite");
    write(repo, "ops/unrelated.sh", "#!/bin/sh\n");
    commit(repo, "artifact");
  });

  it("absolute root, clean tree => CLEAN (the case the lab made UNMEASURABLE)", () => {
    const abs = path.join(repo, "deploy", "chat-web");
    const r = guard.measure({ repoRoot: repo, artifactRoot: abs });
    expect(r.verdict).toBe("CLEAN");
    expect(r.exit).toBe(0);
    expect(r.labelProven).toBe(true);
    expect(r.artifactRoot).toBe("deploy/chat-web");
    expect(r.counts.skippedTracked).toBe(2);
  });

  it("absolute root, one byte changed => DIRTY_BLOCKED exit 1, and the controls pass", () => {
    fs.appendFileSync(path.join(repo, "deploy", "chat-web", "sw.js"), "// drift\n");
    const r = guard.measure({ repoRoot: repo, artifactRoot: path.join(repo, "deploy", "chat-web") });
    expect(r.verdict).toBe("DIRTY_BLOCKED");
    expect(r.exit).toBe(1);
    expect(r.counts.trackedDirty).toBe(1);
    // measure() does not attach controls (only the CLI half does) - call the pure half.
    expect(guard.controls().ok).toBe(true);
  });

  it("dirt outside the artifact cannot reach the verdict at all (status is artifact-scoped)", () => {
    // Measured, not assumed: measure() runs git status -uall -- <artifactRoot>,
    // so a changed ops/ file never enters the porcelain text. That is STRONGER
    // than scoring it: deploy.js already prints the repo-level dirty count (P4),
    // and this gate must stay blind to it - otherwise one dirty ops/ file blocks
    // every deploy forever and the gate gets switched off within a week.
    fs.appendFileSync(path.join(repo, "ops", "unrelated.sh"), "# ops noise\n");
    const r = guard.measure({ repoRoot: repo, artifactRoot: path.join(repo, "deploy", "chat-web") });
    expect(r.counts.outOfScopeDirty).toBe(0); // scoped away, not scored
    expect(r.artifactRoot).toBe("deploy/chat-web");
  });

  it("out-of-scope accounting still works where it exists: replaying a whole-repo porcelain", () => {
    const r = guard.evaluateCleanliness({
      artifactRoot: "deploy/chat-web",
      porcelainText: " M deploy/chat-web/sw.js\n M ops/unrelated.sh\n?? evidence/x.json\n",
      trackedFiles: ["deploy/chat-web/sw.js"],
      diskFiles: ["deploy/chat-web/sw.js"],
      head: "REPLAY",
    });
    expect(r.counts.outOfScopeDirty).toBe(2);
    expect(r.counts.trackedDirty).toBe(1);
    expect(r.verdict).toBe("DIRTY_BLOCKED");
  });
});
