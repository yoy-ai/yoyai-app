// [W358] G5d — a channel the renderer calls, the transport delivers, and main
// never handles. Until this file, that shape printed G5 `pass`.
//
// WHY THIS RULE EXISTS (2026-11-09 04:04 tick, measured not assumed):
//   G5 verified "is the call allowed through preload?" and G5b verified "is the
//   exposed bridge dead?". Neither asked "does anything actually HANDLE it?".
//   G5b explicitly skipped these channels (`called.has(ch)` -> continue) on the
//   assumption that a call implies a handler. That assumption is the false-green:
//   `ipcRenderer.invoke("x")` with no `ipcMain.handle("x")` rejects at runtime
//   ("No handler registered") — the feature is dead but CI prints ✅.
//
//   Measured on the real tree before shipping the rule (probe, not guess):
//     423 exposed / 57 whitelisted / 549 handled / 44 called
//     G5d candidates: 0  ->  0 immediate noise, 0 new red builds.
//   The 549 is a shipping-day snapshot, not a live invariant — handled count
//   moves with every ipcMain.handle added since (551 at commit 7acb0f442).
//   Trust `node scripts/guards/index.js` for live numbers, not this comment.
//
//   SEVERITY: `warn`, exit 0 — same policy as G5b/G5c. Adding a rule that exits 1
//   would change what blocks every commit in this repo; that is a Boss decision,
//   not a heartbeat decision. These tests pin DETECTION (id + channel named),
//   not exit 1. If G5d is ever promoted, edit this file deliberately.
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

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "w358-g5d-"));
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
    JSON.stringify({ name: "w358-fixture", version: "1.0.0", dependencies: {} }, null, 2) + "\n",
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
}

function report(repo) {
  const r = spawnSync("node", ["scripts/guards/index.js", "--json"], { timeout: 120000, cwd: repo, encoding: "utf8", env: GUARD_ENV });
  const parsed = JSON.parse(r.stdout || "[]");
  return { status: r.status, records: parsed, byId: (id) => parsed.find((x) => x.id === id) };
}

const ORPHAN = "w358.orphan.channel";
const OK = "w358.ok.channel";

function preload(repo, channel, extraWl = []) {
  write(
    repo,
    "src/preload.js",
    `const { ipcRenderer } = require("electron");\nconst _wl = ${JSON.stringify(["allowed.one", ...extraWl])};\n` +
      `function scan(){ return ipcRenderer.invoke("${channel}"); }\n`,
  );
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

describe("W358 · G5d positive control — a callable channel with no handler must be reported", () => {
  it("fires on an exposed channel the renderer calls and main never registers", () => {
    preload(repo, ORPHAN);
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("${ORPHAN}");\n`);
    const r = report(repo);
    const g5d = r.byId("G5d");
    expect(g5d, "G5d must exist for a called-but-unhandled channel").toBeTruthy();
    expect(g5d.detail).toContain(ORPHAN);
    expect(g5d.detail).toContain("r.js"); // names the caller, not just the channel
    expect(g5d.level).toBe("warn");
    expect(r.status).toBe(0); // severity pinned: warn never blocks a commit
    // The old false-green: G5 must not also claim pass over the same fixture.
    expect(r.byId("G5")).toBeUndefined();
    // And it must never be mislabelled as a dead bridge (that label means deletable).
    expect(r.byId("G5b")).toBeUndefined();
  });

  it("fires for a whitelist-only channel (generic invoke allowlist, not exposed)", () => {
    // No ipcRenderer.invoke for this channel at all — the generic invoke() gate
    // allows it, so the call still reaches main and still has no handler.
    preload(repo, OK, ["wl.only.channel"]);
    write(repo, "src/main.js", `const { ipcMain } = require("electron");\nipcMain.handle("${OK}", async () => 1);\n`);
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("wl.only.channel");\n`);
    const r = report(repo);
    const g5d = r.byId("G5d");
    expect(g5d).toBeTruthy();
    expect(g5d.detail).toContain("wl.only.channel");
    expect(r.status).toBe(0);
  });
});

describe("W358 · G5d negative controls — silence must be provable, not assumed", () => {
  it("a handled channel is NOT reported", () => {
    preload(repo, OK);
    write(
      repo,
      "src/main.js",
      `const { ipcMain } = require("electron");\nipcMain.handle("${OK}", async () => 1);\nipcMain.handle("allowed.one", async () => 1);\n`,
    );
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("${OK}");\n`);
    const r = report(repo);
    expect(r.byId("G5d")).toBeUndefined();
    expect(r.byId("G5").level).toBe("pass");
  });

  it("a channel main handles through a template-literal over a resolvable list is NOT reported", () => {
    // Proves G5d reuses the same resolvable-dynamic resolution as G5b: it must not
    // punish the dynamic-registration style the repo actually uses.
    const dyn = "w358.dyn.chan";
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction s(){ return ipcRenderer.invoke("${dyn}"); }\n`,
    );
    write(
      repo,
      "src/main.js",
      `const { ipcMain } = require("electron");\nconst NAMES = Object.freeze(["chan"]);\n` +
        `for (const n of NAMES) { ipcMain.handle(\`w358.dyn.\${n}\`, async () => 1); }\nipcMain.handle("allowed.one", async () => 1);\n`,
    );
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("${dyn}");\n`);
    const r = report(repo);
    expect(r.byId("G5d")).toBeUndefined();
  });

  it("a channel framed by an UNRESOLVABLE registration is unproven (G5c), never G5d", () => {
    // We cannot prove the handler is missing -> must not tell anyone it is.
    const dyn = "w358.un.chan";
    write(
      repo,
      "src/preload.js",
      `const { ipcRenderer } = require("electron");\nconst _wl = ["allowed.one"];\nfunction s(){ return ipcRenderer.invoke("${dyn}"); }\n`,
    );
    write(
      repo,
      "src/main.js",
      'const { ipcMain } = require("electron");\nconst nm = process.env.SOMETHING;\n' +
        'ipcMain.handle(`w358.${nm}.chan`, async () => 1);\nipcMain.handle("allowed.one", async () => 1);\n',
    );
    write(repo, "src/renderer/js/r.js", `YOY.invoke("allowed.one");\nYOY.invoke("${dyn}");\n`);
    const r = report(repo);
    expect(r.byId("G5d"), "unprovable must not be reported as unhandled").toBeUndefined();
    const g5c = r.byId("G5c");
    expect(g5c).toBeTruthy();
    expect(g5c.detail).toContain(dyn);
  });

  it("a blocked call (not exposed, not whitelisted) stays G5's finding, not G5d's", () => {
    preload(repo, OK);
    write(
      repo,
      "src/main.js",
      `const { ipcMain } = require("electron");\nipcMain.handle("${OK}", async () => 1);\nipcMain.handle("allowed.one", async () => 1);\n`,
    );
    write(repo, "src/renderer/js/r.js", 'YOY.invoke("allowed.one");\nYOY.invoke("never.routed");\n');
    const r = report(repo);
    expect(r.byId("G5d")).toBeUndefined();
    const g5 = r.byId("G5");
    expect(g5.level).toBe("fail");
    expect(g5.detail).toContain("never.routed");
  });
});
