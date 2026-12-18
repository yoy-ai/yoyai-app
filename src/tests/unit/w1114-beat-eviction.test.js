/**
 * W1114-BEAT-EVICTION — the startup cleanup must never evict the recurring beat.
 *
 * Observed 2026-11-14 (four times in one day: Fay x2, Grace x1, Brian x1): an
 * agent silently loses its 10-minute beat and sits idle while its queue waits.
 *
 * Root cause (reproduced, 26 tasks): cleanupStale() enforced MAX_TASKS with
 * `cleaned.shift()`, i.e. it dropped the OLDEST entry. A beat is created once and
 * never re-created, so it is always the oldest; as dead never-fired tasks
 * accumulated toward the 20-task cap the beat was the first thing deleted —
 * leaving 20 dead tasks and zero live ones. Dedup had the same flaw: on a
 * fingerprint collision the first task in the file won, which could be a dead
 * one-off.
 */
import { describe, it, expect } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const { TaskStore } = require_("../../runtime/scheduler/task-store.js");

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1114-beat-"));
  fs.mkdirSync(path.join(dir, "system"), { recursive: true });
  const s = new TaskStore(dir);
  s.filePath = path.join(dir, "system", "scheduled.json");
  return s;
}

function beat(id, ageDays) {
  return {
    id,
    name: "beat",
    message: "run the next queued transform",
    type: "recurring",
    intervalMs: 600000,
    fireCount: 300,
    createdAt: Date.now() - ageDays * 86400000,
  };
}

// Distinct 4+ char words: the fingerprint keeps the first six words and drops
// 1-char tokens, so numbers alone do NOT make two tasks distinct.
const WORDS = [
  "alpha",
  "bravo",
  "charlie",
  "delta",
  "echoes",
  "foxtrot",
  "golfing",
  "hotel",
  "indigo",
  "juliet",
  "kilo",
  "lima",
  "mango",
  "november",
  "oscar",
  "papa",
  "quebec",
  "romeo",
  "sierra",
  "tango",
  "uniform",
  "victor",
  "whiskey",
  "xray",
  "yankee",
];

function deadOneOff(i, ageDays) {
  return {
    id: "dead-" + WORDS[i],
    name: WORDS[i],
    message: "verify " + WORDS[i] + " subsystem regression sweep",
    type: "once",
    fireCount: 0,
    createdAt: Date.now() - ageDays * 86400000,
  };
}

describe("W1114 beat eviction", () => {
  it("keeps the recurring beat on a cap overflow even when it is the oldest entry", () => {
    const s = tmpStore();
    const tasks = [beat("beat-1", 400)];
    for (let i = 0; i < 25; i++) tasks.push(deadOneOff(i, 25 - i));
    s.save({ tasks });

    const r = s.cleanupStale();
    const after = s.load().tasks;
    expect(after.length).toBeLessThanOrEqual(20);
    expect(after.some((x) => x.id === "beat-1")).toBe(true);
    expect(r.removed).toBeGreaterThanOrEqual(6);
  });

  it("evicts never-fired entries first, not the ones that have fired", () => {
    const s = tmpStore();
    const tasks = [beat("beat-1", 400)];
    for (let i = 0; i < 24; i++) tasks.push(deadOneOff(i, 20 - i));
    s.save({ tasks });

    s.cleanupStale();
    const after = s.load().tasks;
    expect(after.filter((x) => (x.fireCount || 0) > 0)).toHaveLength(1);
    expect(after.filter((x) => (x.fireCount || 0) === 0)).toHaveLength(19);
  });

  it("keeps the live recurring task when fingerprints collide", () => {
    const s = tmpStore();
    const dead = {
      id: "dead-collide",
      name: "ring",
      message: "run the next queued transform",
      type: "recurring",
      intervalMs: 600000,
      fireCount: 0,
      createdAt: Date.now() - 5 * 86400000,
    };
    s.save({ tasks: [dead, beat("beat-1", 400)] }); // dead first — old rule kept this one

    s.cleanupStale();
    const after = s.load().tasks;
    expect(after.some((x) => x.id === "beat-1")).toBe(true);
    expect(after.some((x) => x.id === "dead-collide")).toBe(false);
  });

  it("still enforces the cap when every task is live (no unbounded growth)", () => {
    const s = tmpStore();
    const tasks = [];
    for (let i = 0; i < 22; i++) {
      tasks.push({ ...beat("live-" + i, 50 - i), id: "live-" + WORDS[i] });
    }
    s.save({ tasks });

    s.cleanupStale();
    expect(s.load().tasks.length).toBeLessThanOrEqual(20);
  });
});
