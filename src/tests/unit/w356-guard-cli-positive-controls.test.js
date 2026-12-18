// [W356] The guard suite must be able to go RED — one positive control per guard.
//
// WHY THIS TEST EXISTS (2026-11-09 03:56 tick, measured not assumed):
//   `scripts/guards/index.js` runs 7 guards on every pre-commit and in CI. Only
//   G2 had any behavioural test (w349). A guard that silently stops firing is
//   indistinguishable from a clean repo: it prints "✅ all guards passed" while
//   the incident class walks straight into main. So for the guards that CAN
//   fail, this file injects one real violation each and asserts the CLI exit
//   code — no source-string guessing for the verdicts.
//
//   Probe results this file pins (fixture repo, one violation at a time):
//     G1 broken require          -> exit 1
//     G3 BOM in .json            -> exit 1
//     G4 duplicate top-level var -> exit 1
//     G5 blocked IPC channel     -> exit 1
//     G7 phantom window export   -> exit 1
//     G6 undeclared npm dep      -> exit 0, WARN only (severity gap, see below)
//
//   G6 SEVERITY GAP (recorded, deliberately not changed here): an undeclared
//   dep that "works locally from node_modules" crashes on a fresh install — the
//   guard text says so — yet it records level:"warn" and exits 0. Promoting it
//   to "fail" changes what blocks every commit in this repo, which is a Boss
//   decision, not a heartbeat decision. This test therefore pins DETECTION
//   (the module name appears in the report) rather than trying to smuggle in a
//   severity change.
//
//   Also pinned: `--json` used to append the human footer to stdout, so
//   `node scripts/guards/index.js --json | jq` died with
//   "Unexpected non-whitespace character after JSON at position 1032". The
//   machine interface is documented in the guard file itself (G3 ratchet note),
//   so a prose footer on stdout is a false machine interface. Fixed in
//   0971cc550+; test below is the ratchet against it coming back.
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

/** Fixture must mirror the real layout: the guard derives ROOT from its own
 *  path, so it has to live at <repo>/scripts/guards/index.js. */
function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "w356-guard-"));
  fs.mkdirSync(path.join(repo, "scripts", "guards"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src", "renderer", "js"), { recursive: true });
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
  fs.writeFileSync(
    path.join(repo, "package.json"),
    JSON.stringify({ name: "w356-fixture", version: "1.0.0", dependencies: {} }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(repo, "src", "a.js"), "module.exports = 1;\n");
  const r = spawnSync(
    "bash",
    ["-c", "git init -q . && git config user.email t@t && git config user.name t && git add -A && git commit -qm base"],
    { timeout: 120000, cwd: repo, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`fixture git init failed: ${r.stderr}`);
  return repo;
}

function runGuard(repo, args = []) {
  const r = spawnSync("node", ["scripts/guards/index.js", ...args], {
    timeout: 120000,
    cwd: repo,
    encoding: "utf8",
    env: GUARD_ENV,
  });
  return { status: r.status, out: r.stdout || "", err: r.stderr || "" };
}

/** A red run must name the guard that went red, not merely exit non-zero. */
function expectRedBy(result, id) {
  expect(result.status).toBe(1);
  expect(result.out).toContain(id);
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

describe("W356 guard CLI — machine interface (`--json`)", () => {
  it("stdout is PURE JSON that a consumer can parse (footer goes to stderr)", () => {
    const { status, out } = runGuard(repo, ["--json"]);
    expect(status).toBe(0);
    // Would have thrown before the footer fix: JSON array + "✅ all guards passed".
    const parsed = JSON.parse(out);
    expect(Array.isArray(parsed)).toBe(true);
    const ids = parsed.map((r) => r.id);
    for (const id of ["G1", "G2", "G3", "G4", "G5", "G6", "G7"]) expect(ids).toContain(id);
    for (const r of parsed) expect(["pass", "warn", "fail"]).toContain(r.level);
  });

  it("stays parseable AND exits 1 when a guard goes red (no prose smuggled into stdout)", () => {
    fs.writeFileSync(path.join(repo, "src", "a.js"), 'module.exports = require("./nope-xyz");\n');
    const { status, out } = runGuard(repo, ["--json"]);
    expect(status).toBe(1);
    const parsed = JSON.parse(out);
    expect(parsed.find((r) => r.id === "G1").level).toBe("fail");
  });
});

describe("W356 guard CLI — positive controls (each guard must be able to go RED)", () => {
  it("clean fixture is green (control — proves the fixture is not the failure)", () => {
    const { status, out } = runGuard(repo);
    expect(status).toBe(0);
    expect(out).toContain("all guards passed");
  });

  it("G1 fires on a broken relative require", () => {
    fs.writeFileSync(path.join(repo, "src", "a.js"), 'module.exports = require("./nope-xyz");\n');
    const res = runGuard(repo);
    expectRedBy(res, "G1");
    expect(res.out).toContain("nope-xyz");
  });

  it("G3 fires on a BOM in .json (the un-strippable case)", () => {
    fs.writeFileSync(path.join(repo, "src", "bad.json"), '\uFEFF{"x":1}\n');
    expectRedBy(runGuard(repo), "G3");
  });

  it("G4 fires on a duplicate top-level declaration across renderer files", () => {
    fs.writeFileSync(path.join(repo, "src", "renderer", "js", "a.js"), "var w356dup = 1;\n");
    fs.writeFileSync(path.join(repo, "src", "renderer", "js", "b.js"), "var w356dup = 2;\n");
    const res = runGuard(repo);
    expectRedBy(res, "G4");
    expect(res.out).toContain("w356dup");
  });

  it("G5 fires when the renderer calls an IPC channel preload neither whitelists nor exposes", () => {
    fs.writeFileSync(
      path.join(repo, "src", "preload.js"),
      'const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\n',
    );
    fs.writeFileSync(path.join(repo, "src", "renderer", "js", "c.js"), 'YOY.invoke("w356.blocked");\n');
    const res = runGuard(repo);
    expectRedBy(res, "G5");
    expect(res.out).toContain("w356.blocked");
  });

  it("G7 fires on a bare window.* export whose identifier is defined nowhere", () => {
    fs.writeFileSync(path.join(repo, "src", "renderer", "js", "p.js"), "window.w356Phantom = w356Phantom;\n");
    const res = runGuard(repo);
    expectRedBy(res, "G7");
    expect(res.out).toContain("w356Phantom");
  });

  it("G6 DETECTS an undeclared npm dep (records warn today — severity pinned as-is)", () => {
    fs.writeFileSync(path.join(repo, "src", "c.js"), 'module.exports = require("w356-left-pad");\n');
    const res = runGuard(repo, ["--json"]);
    // Not asserting exit 1 on purpose: G6 is warn-level today. If someone
    // promotes it to fail, this test must be updated deliberately.
    const g6 = JSON.parse(res.out).find((r) => r.id === "G6");
    expect(g6.level).not.toBe("pass");
    expect(g6.detail).toContain("w356-left-pad");
  });
});
