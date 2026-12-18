/**
 * [W349] G2 single-owner contract — the guard must DELEGATE the conflict-marker
 * class to scripts/guards/preflight-markers.sh, not keep its own scanner.
 *
 * WHY THIS TEST EXISTS (real incident, 2026-11-09):
 *   G2 owned its own walk + regex. On commit e8c6176ef that scanner was blind
 *   to four whole classes, and injecting markers into them still printed
 *   "all guards passed" / exit 0:
 *     1. .github/workflows/*.yml      → ext set was .js/.cjs/.json/.html/.css
 *     2. .husky/pre-commit (no ext)   → same, and dot-dirs were skipped entirely
 *     3. diff3 `|||||||` block        → regex had only <<<<<<< ======= >>>>>>>
 *     4. conflicted ROOT package.json → Node dies at startup
 *                                       (ERR_INVALID_PACKAGE_CONFIG) before any
 *                                       guard body runs — unfixable in node
 *   Because `npm run guard` and .github/workflows/sync-check.yml both run
 *   `node scripts/guards/index.js`, CI was green on exactly the files that
 *   break a commit. A shell layer was added, but until this test the two
 *   owners could drift apart again with nobody noticing. Hence: behaviour
 *   tests on the guard's real exit code, in a real git repo.
 *
 * Every case below runs the actual `node scripts/guards/index.js` and asserts
 * its exit code — no source-string guessing for the verdicts.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const REPO = process.cwd();
const GUARD = path.join(REPO, "scripts", "guards", "index.js");
// G9 requires acorn, which lives in the repo's node_modules. The fixture is a
// throwaway git repo (no install), so point Node's resolver at the real tree —
// a symlinked fixture/node_modules is the exact shape that once gave vitest a
// duplicate identity, and the guard only needs module resolution here.
const GUARD_ENV = { ...process.env, NODE_PATH: path.join(REPO, "node_modules") };
const PREFLIGHT = path.join(REPO, "scripts", "guards", "preflight-markers.sh");

const MARKERS = "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n";

function git(cwd, cmd) {
  const r = spawnSync("bash", ["-c", cmd], { timeout: 120000, cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git setup failed: ${cmd}\n${r.stderr}`);
  return r.stdout;
}

/** Fixture = a minimal git repo the guard can scan: the guard derives ROOT from
 *  its own path, so it must live at <repo>/scripts/guards/. */
function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "w349-g2-"));
  fs.mkdirSync(path.join(repo, "scripts", "guards"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".github", "workflows"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".husky"), { recursive: true });
  // [2026-11-24] Copy the WHOLE guards dir, not two files. G9 (empty-catch
  // ceiling) made index.js require ./empty-catch-ratchet.js; the fixture only
  // shipped index.js + preflight-markers.sh, so the guard failed CLOSED on a
  // clean fixture and the "clean is green" control turned red on main. Any
  // future guard module is picked up without another fixture edit.
  fs.cpSync(path.dirname(GUARD), path.join(repo, "scripts", "guards"), { recursive: true });
  // G9 (empty-catch ceiling) reads its table out of the ratchet test; without it
  // the guard FAILS CLOSED and every other verdict in this fixture turns red.
  // Ship the real table so the fixture also notices a change in its format.
  fs.mkdirSync(path.join(repo, "src", "tests", "unit"), { recursive: true });
  fs.copyFileSync(
    path.join(REPO, "src", "tests", "unit", "w1116-empty-catch-ratchet.test.js"),
    path.join(repo, "src", "tests", "unit", "w1116-empty-catch-ratchet.test.js"),
  );
  fs.writeFileSync(path.join(repo, "package.json"), '{"name":"w349-fixture","version":"1.0.0"}\n');
  fs.writeFileSync(path.join(repo, "src", "a.js"), "module.exports = 1;\n");
  fs.writeFileSync(path.join(repo, ".github", "workflows", "ci.yml"), "name: ci\n");
  fs.writeFileSync(path.join(repo, ".husky", "pre-commit"), "#!/bin/sh\n");
  git(repo, "git init -q . && git config user.email t@t && git config user.name t");
  return repo;
}

function commitAll(repo, msg = "fixture") {
  git(repo, "git add -A && git commit -qm " + msg);
}

function runGuard(repo) {
  const r = spawnSync("node", ["scripts/guards/index.js"], {
    timeout: 120000,
    cwd: repo,
    encoding: "utf8",
    env: GUARD_ENV,
  });
  return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
}

let repo;
beforeEach(() => {
  repo = makeRepo();
});
afterEach(() => {
  try {
    fs.rmSync(repo, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

describe("W349 G2 single owner — guard delegates the marker class to the shell scanner", () => {
  it("clean fixture is green (control — proves the fixture itself is not the failure)", () => {
    commitAll(repo);
    const { status, out } = runGuard(repo);
    expect(status).toBe(0);
    expect(out).toMatch(/G2 .*unresolved conflict markers/s);
  });

  it("reports the single owner instead of describing its own walk", () => {
    commitAll(repo);
    const { out } = runGuard(repo);
    // The pass detail must name the shell layer. If someone re-inlines a private
    // scanner, this string disappears and the class can drift blind again.
    expect(out).toContain("preflight-markers.sh");
    expect(out).toMatch(/✅ G2|G2\s+unresolved conflict markers/);
  });

  it("BLIND CLASS 1 — markers in .github/workflows/*.yml now fail the guard (was exit 0)", () => {
    fs.appendFileSync(path.join(repo, ".github", "workflows", "ci.yml"), MARKERS);
    commitAll(repo);
    const { status, out } = runGuard(repo);
    expect(status).toBe(1);
    expect(out).toContain(".github/workflows/ci.yml");
    expect(out).toMatch(/G2/);
  });

  it("BLIND CLASS 2 — markers in extensionless .husky/pre-commit now fail (was exit 0)", () => {
    fs.appendFileSync(path.join(repo, ".husky", "pre-commit"), MARKERS);
    commitAll(repo);
    const { status, out } = runGuard(repo);
    expect(status).toBe(1);
    expect(out).toContain(".husky/pre-commit");
  });

  it("BLIND CLASS 3 — diff3 ||||||| merge-base marker now fails (old regex missed it)", () => {
    fs.writeFileSync(
      path.join(repo, "src", "a.js"),
      "<<<<<<< HEAD\nours\n||||||| base\nbase\n=======\ntheirs\n>>>>>>> branch\n",
    );
    commitAll(repo);
    const { status, out } = runGuard(repo);
    expect(status).toBe(1);
    expect(out).toContain("src/a.js");
  });

  it("does NOT fire on a legal Markdown setext H1 underline (no false red)", () => {
    fs.writeFileSync(path.join(repo, "NOTES.md"), "Title\n=======\n\nbody\n");
    commitAll(repo);
    const { status } = runGuard(repo);
    expect(status).toBe(0);
  });

  it("non-git export still falls back to the node walk (no coverage lost outside git)", () => {
    fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
    fs.writeFileSync(path.join(repo, "src", "a.js"), MARKERS);
    const { status, out } = runGuard(repo);
    expect(status).toBe(1);
    expect(out).toContain("src/a.js");
  });

  it("a repo whose scanner is missing fails CLOSED, never silently green", () => {
    commitAll(repo);
    fs.rmSync(path.join(repo, "scripts", "guards", "preflight-markers.sh"));
    const { status, out } = runGuard(repo);
    expect(status).toBe(1);
    expect(out).toMatch(/G2/);
  });
});
