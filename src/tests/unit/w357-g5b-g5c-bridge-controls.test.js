// [W357] G5b / G5c must be able to go RED — the last two IPC sub-rules with no control.
//
// WHY THIS FILE EXISTS (2026-11-09 04:01 tick, measured not assumed):
//   W356 pinned one end-to-end positive control per guard (G1–G7) and recorded
//   that G5b (dead preload bridges) had none. p3-152 covers the *parsing*
//   internals of `collectHandledChannels` (R1–R10) but never runs the CLI, so
//   nothing proved the dead/proven split actually reaches a report. A regex that
//   silently stops matching — or a split that inverts — leaves every test green
//   while `npm run guard` prints "✅ all guards passed".
//
//   Probe results pinned here (fixture repo, one shape at a time, via CLI):
//     preload exposes channel, nothing handles/calls it  -> G5b warn, names channel, exit 0
//     ... plus ipcMain.handle(same channel)              -> no G5b (negative control)
//     ... plus renderer invokes it                       -> no G5b (negative control)
//     ... matches an unresolvable `ipcMain.handle(\`a-${x}-b\`)` -> G5c unproven, NOT G5b
//     ... exposed from src/preload-parts/*.js            -> still covered (the
//         preload-parts split is scanned; a dead bridge there is not invisible)
//
//   SEVERITY IS PINNED AS-IS: G5b is `warn` and exits 0. Promoting it to `fail`
//   changes what blocks every commit in this repo — a Boss decision, not a
//   heartbeat decision. These tests assert DETECTION (id + channel named), not
//   exit 1. If G5b is ever promoted, update this file deliberately.
//
//   KNOWN GAP RECORDED, NOT FIXED HERE (see the last test): a channel the
//   renderer calls, that preload exposes, that main NEVER handles, is currently
//   reported as G5 `pass` ("0 handled"). G5b skips it (`called.has(ch)` →
//   continue) on the assumption a call implies a handler. That assumption is
//   exactly the silent-false-green class this suite exists to catch, but adding
//   a new rule changes the blocking surface, so it is pinned as a
//   characterisation test and logged for Boss. It is deliberately NOT described
//   as correct behaviour.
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

/** The guard derives ROOT from its own path, so the fixture must mirror the
 *  real layout: <repo>/scripts/guards/index.js. */
function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "w357-g5b-"));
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
    JSON.stringify({ name: "w357-fixture", version: "1.0.0", dependencies: {} }, null, 2) + "\n",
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

function write(repo, rel, content) {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function runGuard(repo) {
  const r = spawnSync("node", ["scripts/guards/index.js", "--json"], {
    timeout: 120000,
    cwd: repo,
    encoding: "utf8",
    env: GUARD_ENV,
  });
  return { status: r.status, out: r.stdout || "", err: r.stderr || "" };
}

/** Parse the machine interface and pull a sub-rule record by id. */
function report(repo) {
  const { status, out } = runGuard(repo);
  const parsed = JSON.parse(out);
  return {
    status,
    records: parsed,
    byId: (id) => parsed.find((r) => r.id === id),
  };
}

const DEAD = "g5b.dead.channel";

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

describe("W357 · G5b positive control — a dead preload bridge must be reported", () => {
  it("fires and names the channel when preload exposes it and nothing handles or calls it", () => {
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction scan(){ return ipcRenderer.invoke("${DEAD}"); }\n`,
    );
    write(repo, "src/renderer/js/r.js", 'YOY.invoke("allowed.one");\n');
    const r = report(repo);
    const g5b = r.byId("G5b");
    expect(g5b, "G5b must be present when a bridge is dead").toBeTruthy();
    expect(g5b.level).not.toBe("pass");
    expect(g5b.detail).toContain(DEAD);
    // Severity pinned as-is: warn must not silently become a commit blocker.
    expect(g5b.level).toBe("warn");
    expect(r.status).toBe(0);
  });

  it("negative control — a handled channel is NOT reported dead", () => {
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction scan(){ return ipcRenderer.invoke("${DEAD}"); }\n`,
    );
    write(repo, "src/renderer/js/r.js", 'YOY.invoke("allowed.one");\n');
    write(
      repo,
      "src/main.js",
      `const { ipcMain } = require("electron");\nipcMain.handle("${DEAD}", async () => 1);\nipcMain.handle("allowed.one", async () => 1);\n`,
    );
    const r = report(repo);
    expect(r.byId("G5b")).toBeUndefined();
    expect(r.byId("G5").level).toBe("pass");
  });

  it("negative control — a channel the renderer actually calls is NOT reported dead", () => {
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction scan(){ return ipcRenderer.invoke("${DEAD}"); }\n`,
    );
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("${DEAD}");\n`);
    const r = report(repo);
    expect(r.byId("G5b")).toBeUndefined();
  });

  it("covers a bridge exposed from src/preload-parts/, not just src/preload.js", () => {
    // AME Cycle 18 split preload into parts; a dead bridge hiding in a part file
    // must not be invisible to the guard.
    write(repo, "src/preload.js", 'const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\n');
    write(
      repo,
      "src/preload-parts/extra.js",
      `const { ipcRenderer } = require("electron");\nfunction x(){ return ipcRenderer.invoke("${DEAD}"); }\n`,
    );
    write(repo, "src/renderer/js/r.js", 'YOY.invoke("allowed.one");\n');
    const r = report(repo);
    const g5b = r.byId("G5b");
    expect(g5b).toBeTruthy();
    expect(g5b.detail).toContain(DEAD);
  });
});

describe("W357 · G5c — unprovable must never be reported as dead (the destructive path)", () => {
  it("an unresolvable dynamic registration makes the channel UNPROVEN, not dead", () => {
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction scan(){ return ipcRenderer.invoke("dyn.real.chan"); }\n`,
    );
    write(
      repo,
      "src/main.js",
      'const { ipcMain } = require("electron");\nconst nm = process.env.SOMETHING;\nipcMain.handle(`dyn.${nm}.chan`, async () => 1);\n',
    );
    write(repo, "src/renderer/js/r.js", 'YOY.invoke("allowed.one");\n');
    const r = report(repo);
    const g5c = r.byId("G5c");
    expect(g5c, "G5c must report the unproven bridge").toBeTruthy();
    expect(g5c.level).not.toBe("pass");
    expect(g5c.detail).toContain("dyn.real.chan");
    // The destructive failure mode: a live bridge labelled dead -> deleted.
    expect(r.byId("G5b"), "an unprovable channel must never be labelled dead").toBeUndefined();
  });

  it("a death-shaped channel that matches NO unresolved frame is still reported dead", () => {
    // Proves the G5c escape hatch is narrow: framing must actually match.
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction scan(){ return ipcRenderer.invoke("${DEAD}"); }\n`,
    );
    write(
      repo,
      "src/main.js",
      'const { ipcMain } = require("electron");\nconst nm = process.env.SOMETHING;\nipcMain.handle(`dyn.${nm}.chan`, async () => 1);\n',
    );
    write(repo, "src/renderer/js/r.js", 'YOY.invoke("allowed.one");\n');
    const r = report(repo);
    expect(r.byId("G5b").detail).toContain(DEAD);
  });
});

describe("W357 · KNOWN GAP — CLOSED by G5d (2026-11-09 04:21 tick)", () => {
  it("called-but-never-handled is now reported as G5d, not a silent green G5 pass", () => {
    // renderer invokes it, preload exposes it, main registers nothing.
    // G5b skips it because `called.has(ch)`; G5 never saw a blocked call because
    // the channel IS exposed. Until this tick the whole run reported `pass` with
    // 0 handled — a silent no-op at runtime that looked clean in CI.
    //
    // W358 added G5d for exactly this shape. This test is the deliberate,
    // visible edit the old characterisation test asked for: it now asserts the
    // rule fires (id + channel named) instead of pinning the green gap.
    // Full control matrix (negatives, dynamic framing, whitelist-only) is in
    // w358-g5d-unhandled-channel.test.js.
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction scan(){ return ipcRenderer.invoke("${DEAD}"); }\n`,
    );
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("${DEAD}");\n`);
    const r = report(repo);
    expect(r.byId("G5b")).toBeUndefined();
    const g5d = r.byId("G5d");
    expect(g5d, "a callable-but-unhandled channel must be reported").toBeTruthy();
    expect(g5d.detail).toContain(DEAD);
    expect(r.byId("G5"), "G5 must not also claim pass over the same fixture").toBeUndefined();
    // Severity pinned as-is: warn keeps the commit-blocking surface untouched.
    expect(g5d.level).toBe("warn");
    expect(r.status).toBe(0);
  });
});
