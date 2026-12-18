// [W72 2026-10-18] LEDGER INTEGRITY GATE
// Real defect it closes: AME ledgers written by any path other than _persist()
// can carry a counts block that contradicts their own units.
//   SUPABASE-COMPLETE-2026-10-17 -> counts {pending:12, done:0} while 12 done
//   HARDEN-2026-10-17           -> counts missing entirely
// Every consumer (progress card, resume decision, HUD) trusts the summary, so a
// lying ledger silently misreports mission state. load() now heals + records it.
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");

function seed(units, counts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w72-ledger-"));
  const ledger = {
    id: path.basename(dir),
    objective: "w72 fixture",
    status: "complete",
    units,
  };
  if (counts !== undefined) ledger.counts = counts;
  fs.writeFileSync(path.join(dir, "mission.json"), JSON.stringify(ledger, null, 2));
  return dir;
}
const u = (i, status) => ({ id: "u" + i, title: "unit " + i, status });

describe("W72 ledger integrity gate", () => {
  it("heals a ledger whose counts contradict its units (SUPABASE case)", () => {
    const units = [...Array(12)].map((_, i) => u(i, "done")).concat([...Array(4)].map((_, i) => u(100 + i, "parked")));
    const dir = seed(units, { pending: 12, running: 0, done: 0, blocked: 0, parked: 4, review: 0 });
    const store = new MissionStore({ dir });
    const d = store.load();

    expect(d.counts.done).toBe(12);
    expect(d.counts.pending).toBe(0);
    expect(d.counts.parked).toBe(4);
    expect(d.countsRepaired).toBeTruthy();
    expect(d.countsRepaired.claimed.done).toBe(0);
    expect(d.countsRepaired.actual.done).toBe(12);
  });

  it("heals a ledger with no counts block at all (HARDEN case)", () => {
    const dir = seed([u(0, "done"), u(1, "done"), u(2, "parked")]); // counts omitted
    const d = new MissionStore({ dir }).load();
    expect(d.counts.done).toBe(2);
    expect(d.counts.parked).toBe(1);
    expect(d.countsRepaired.claimed).toBe(null);
  });

  it("does NOT touch a ledger whose counts already match", () => {
    const units = [u(0, "done"), u(1, "parked")];
    const dir = seed(units, { pending: 0, running: 0, done: 1, blocked: 0, parked: 1, review: 0 });
    const d = new MissionStore({ dir }).load();
    expect(d.counts.done).toBe(1);
    expect(d.countsRepaired).toBeUndefined();
  });

  it("never mutates the units themselves while healing", () => {
    const units = [u(0, "done"), u(1, "done")];
    const snapshot = JSON.stringify(units);
    const d = new MissionStore({ dir: seed(units, { pending: 2, done: 0 }) }).load();
    expect(JSON.stringify(d.units)).toBe(snapshot);
    expect(d.units.length).toBe(2);
  });

  // ── W74: the repair must reach DISK, not just this process's memory ──
  it("W74: writes the healed counts back to mission.json", () => {
    const units = [...Array(3)].map((_, i) => u(i, "done"));
    const dir = seed(units, { pending: 3, running: 0, done: 0, blocked: 0, parked: 0, review: 0 });
    new MissionStore({ dir }).load();

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "mission.json"), "utf-8"));
    expect(onDisk.counts.done).toBe(3);
    expect(onDisk.counts.pending).toBe(0);
    expect(onDisk.countsRepaired).toBeTruthy();
    expect(onDisk.countsRepaired.claimed.done).toBe(0);
  });

  it("W74: a second load does not repair again (disk is already correct)", () => {
    const dir = seed([u(0, "done")], { pending: 1, running: 0, done: 0, blocked: 0, parked: 0, review: 0 });
    const first = new MissionStore({ dir }).load();
    const at = first.countsRepaired.at;

    const second = new MissionStore({ dir }).load();
    expect(second.countsRepaired.at).toBe(at); // same record, no new repair
    expect(second.counts.done).toBe(1);
  });

  it("W74: does NOT write while a live runner holds the lock", () => {
    const dir = seed([u(0, "done")], { pending: 1, running: 0, done: 0, blocked: 0, parked: 0, review: 0 });
    fs.writeFileSync(path.join(dir, ".lock"), JSON.stringify({ owner: "test", pid: process.pid, at: Date.now() }));

    const d = new MissionStore({ dir }).load();
    expect(d.counts.done).toBe(1); // memory is healed for this reader

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "mission.json"), "utf-8"));
    expect(onDisk.counts.done).toBe(0); // disk untouched — the runner owns the file
  });

  it("W74 anti-neuter: load() must call the write-back when it heals", () => {
    // If someone removes `if (this._reconcileCounts()) this._persistHealedCounts();`
    // the heal silently becomes memory-only again (the exact W72 defect).
    const src = fs.readFileSync(path.join(__dirname, "../../runtime/ame/mission-store.js"), "utf-8");
    // [silent-catch sweep re-anchor 2026-11-09] mission-store.js +21/-2 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    expect(src).toContain("_persistHealedCounts()");
    expect(/_reconcileCounts\(\)\)\s*this\._persistHealedCounts\(\)/.test(src)).toBe(true);
  });

  it("anti-neuter: load() must invoke the reconciler (countsRepaired is the proof)", () => {
    // If someone deletes the _reconcileCounts() call from load(), the previous
    // assertions still pass on correct data — this one fails.
    const dir = seed([u(0, "blocked")], { pending: 0, running: 0, done: 1, blocked: 0, parked: 0, review: 0 });
    const d = new MissionStore({ dir }).load();
    expect(d.countsRepaired).toBeTruthy();
    expect(d.counts.blocked).toBe(1);
    expect(d.counts.done).toBe(0);
  });
});
