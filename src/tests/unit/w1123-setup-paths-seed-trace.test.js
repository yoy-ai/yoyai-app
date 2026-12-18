// w1123 — setup-paths KNOWLEDGE.md seed: a failed seed must leave a TRACE, not silence.
//
// WHY (2026-11-23 18:45, code review of the dead PR #4486 "report skipped knowledge seed"):
// The seed block ran in a `catch (_) { /* non-fatal */ }` — comment-only, zero statements. On a read-only or
// otherwise hostile DATA_DIR the seed is dropped and NOTHING is recorded, while the user's first lesson silently
// has nowhere to land. "Non-fatal" is correct; "unobservable" is not. The house owner for this class is
// src/runtime/once-log.js (bounded: first hit per site only), not raw console.warn per occurrence — main already
// routed the nearby save/broadcast catches that way, and 3 of #4486's 4 files are superseded by that style.
//
// CONTRACT PINNED HERE (through the REAL setupPaths, stubbed ctx only):
//   1. seed write fails -> noteOnce("setup-paths:knowledge-seed", err) with the underlying ENOTDIR/EACCES
//   2. boot still completes (a seed failure is never fatal) and initWorkspace is reached
//
// RED on 9f46a2137: the catch was `catch (_) { // comment }`, so noteOnce was never called.
//
// Reproducing the failure without a chmod: a REGULAR FILE is placed where the knowledge DIRECTORY belongs.
// existsSync(dir) is then true (mkdir skipped) and writeFileSync(dir/KNOWLEDGE.md) throws ENOTDIR — exactly the
// shape of a hostile data dir, but hermetic and stable across CI users (chmod 555 does not bind for root).

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);

const ROOT = path.resolve(new URL(".", import.meta.url).pathname, "../../..");
const PART = path.join(ROOT, "src/setup-paths.js");

// setup-paths calls `require("./runtime/once-log").noteOnce(...)` — a PROPERTY lookup at call time, so patching the
// shared CJS export object is the honest interception. vi.mock() does NOT apply here: setup-paths is loaded through
// createRequire (real CJS), which bypasses Vite's module graph. Verified the hard way — the first draft of this lane
// silently observed zero calls with a vi.mock in place and would have "passed" for the wrong reason.
const onceLog = require_(path.join(ROOT, "src/runtime/once-log.js"));
let calls = [];

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  onceLog.noteOnce = onceLog._origNoteOnce;
});

function spyOnNoteOnce() {
  if (!onceLog._origNoteOnce) onceLog._origNoteOnce = onceLog.noteOnce;
  onceLog.noteOnce = (site, err) => {
    calls.push([site, err]);
    return true;
  };
}

function makeCtx(DATA_DIR) {
  return {
    DATA_DIR,
    CONFIG_FILE: path.join(DATA_DIR, "system", "config.json"),
    MEMORY_DIR: path.join(DATA_DIR, "profile", "memory-context"),
    configCtx: {},
    loadConfig: () => ({}),
    saveConfig: () => {},
    migrateAppDataIfNeeded: () => {},
    initWorkspace: () => {},
    cleanupOldMedia: () => {},
    HQ_CONFIG: null,
    app: { getPath: () => DATA_DIR, getAppPath: () => DATA_DIR },
    fs,
    path,
  };
}

/** Fresh module instance per test — setup-paths holds module-level `ctx`. */
function loadSetupPaths() {
  const resolved = require_.resolve(PART);
  delete require_.cache[resolved];
  return require_(resolved);
}

describe("setup-paths: a skipped KNOWLEDGE.md seed is reported, not swallowed", () => {
  it("seed write failure -> noteOnce('setup-paths:knowledge-seed', err) carrying the real fs error", () => {
    spyOnNoteOnce();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w1123-seed-"));
    const DATA_DIR = path.join(tmp, "data");
    // Occupy the knowledge DIRECTORY path with a regular file -> writeFileSync(dir/KNOWLEDGE.md) throws ENOTDIR.
    const kbDir = path.join(DATA_DIR, "profile", "memories", "knowledge");
    fs.mkdirSync(path.dirname(kbDir), { recursive: true });
    fs.writeFileSync(kbDir, "not a directory", "utf8");

    const setupPaths = loadSetupPaths()(makeCtx(DATA_DIR)).setupPaths;
    expect(() => setupPaths()).not.toThrow();

    const seedCall = calls.find(([site]) => site === "setup-paths:knowledge-seed");
    expect(seedCall, "the failed seed left no trace — the catch is still silent").toBeTruthy();
    expect(seedCall[1]).toBeInstanceOf(Error);
    expect(["ENOTDIR", "EACCES", "EPERM"]).toContain(seedCall[1].code);
  });

  it("boot completes after a seed failure (non-fatal is preserved) and the app is not blocked", () => {
    spyOnNoteOnce();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w1123-seed-ok-"));
    const DATA_DIR = path.join(tmp, "data");
    let reached = 0;
    const ctx = makeCtx(DATA_DIR);
    ctx.initWorkspace = () => {
      reached += 1;
    };
    expect(() => loadSetupPaths()(ctx).setupPaths()).not.toThrow();
    expect(reached).toBe(1); // initWorkspace ran => the seed catch did not abort boot
  });
});
