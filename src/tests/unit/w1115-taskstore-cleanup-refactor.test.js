// W1115 — cleanupStale() was split into named owners to clear a
// sonarjs/cognitive-complexity warning (32 vs the 30 limit) in
// src/runtime/scheduler/task-store.js.
//
// The split is a PURE MOVE: _collapseDuplicate / _isExpired / _enforceTaskLimit
// are the same statements, lifted out of one function body. These tests exist so
// that claim is checkable rather than asserted — they pin the three behaviours
// that the extraction could plausibly have broken:
//   1. dedupe keeps the task that actually RAN          ([W1114])
//   2. expiry still removes never-fired tasks > 30 days old
//   3. the cap evicts by VALUE, never by position       ([W1114])
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { TaskStore } = require("../../runtime/scheduler/task-store.js");

const DAY = 24 * 60 * 60 * 1000;

let tmpRoot;
let store;

/** Seed the on-disk store and hand back a TaskStore pointed at it. */
function seed(tasks) {
  store = new TaskStore(path.join(tmpRoot, "profile", "tasks"));
  fs.mkdirSync(path.dirname(store.filePath), { recursive: true });
  fs.writeFileSync(store.filePath, JSON.stringify({ tasks, monitors: [], queue: [] }), "utf8");
  return store;
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "w1115-taskstore-"));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("W1115 TaskStore.cleanupStale — extracted helpers preserve behaviour", () => {
  it("returns the empty-guard shape and does not write when there are no tasks", () => {
    store = new TaskStore(path.join(tmpRoot, "profile", "tasks"));
    expect(store.cleanupStale()).toEqual({ removed: 0, deduped: 0 });
  });

  it("dedupes by fingerprint and keeps the task that actually fired (W1114)", () => {
    seed([
      { id: "dead", fingerprint: "once:1", fireCount: 0, createdAt: Date.now() },
      { id: "live", fingerprint: "once:1", fireCount: 5, createdAt: Date.now() },
    ]);

    const res = store.cleanupStale();
    expect(res.deduped).toBe(1);
    expect(res.remaining).toBe(1);
    // The survivor must be the one with fire history, not the first one seen.
    expect(store.getTasks().map((t) => t.id)).toEqual(["live"]);
  });

  it("removes a never-fired task created more than 30 days ago", () => {
    seed([{ id: "ancient", fingerprint: "once:2", fireCount: 0, createdAt: Date.now() - 31 * DAY }]);

    const res = store.cleanupStale();
    expect(res.removed).toBe(1);
    expect(store.getTasks()).toHaveLength(0);
  });

  it("keeps a never-fired task created recently", () => {
    seed([{ id: "fresh", fingerprint: "once:3", fireCount: 0, createdAt: Date.now() - 1 * DAY }]);

    const res = store.cleanupStale();
    expect(res.removed).toBe(0);
    expect(store.getTasks().map((t) => t.id)).toEqual(["fresh"]);
  });

  it("enforces MAX_TASKS by dropping never-fired one-offs first (W1114)", () => {
    const tasks = [];
    // A live recurring task sits FIRST — position-based eviction would kill it.
    tasks.push({ id: "beat", fingerprint: "interval:0", intervalMs: 600000, fireCount: 12, createdAt: Date.now() });
    for (let i = 1; i <= 20; i++) {
      tasks.push({ id: `dead${i}`, fingerprint: `once:dead${i}`, fireCount: 0, createdAt: Date.now() });
    }
    seed(tasks);

    const res = store.cleanupStale();
    expect(res.removed).toBe(1); // 21 tasks -> cap 20
    expect(res.remaining).toBe(20);
    const ids = store.getTasks().map((t) => t.id);
    expect(ids).toContain("beat"); // the recurring beat survived
    expect(ids.filter((id) => id.startsWith("dead"))).toHaveLength(19);
  });

  it("exposes the three extracted owners as methods (single-owner shape)", () => {
    store = new TaskStore(path.join(tmpRoot, "profile", "tasks"));
    expect(typeof store._collapseDuplicate).toBe("function");
    expect(typeof store._isExpired).toBe("function");
    expect(typeof store._enforceTaskLimit).toBe("function");
  });
});
