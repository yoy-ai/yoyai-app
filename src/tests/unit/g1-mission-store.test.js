/**
 * AME Mission Store — Wave G1 tests
 *
 * Verifies the persistent ledger contract:
 *   - create + reload (durability)
 *   - cursor advance (dependency-aware)
 *   - unit state machine (start/done/park/block/review)
 *   - single-runner lock (acquire/deny/stale-reclaim/release)
 *   - append-only journal (plan versioning + rationale)
 *   - re-entry brief ("big picture" for a fresh session)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore, UNIT_STATUS, MISSION_STATUS } = require("../../runtime/ame/mission-store.js");

let dir;

function mkStore(opts = {}) {
  return new MissionStore({ dir, id: "m-test", ...opts });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-ms-"));
});

afterEach(() => {
  rmTmpDir(dir);
});

describe("MissionStore — lifecycle & durability", () => {
  it("creates a mission with units and persists it atomically", () => {
    const ms = mkStore();
    ms.create({
      objective: "Ship the AME",
      plan: [{ title: "mission-store" }, { title: "runner" }, { title: "router" }],
    });

    expect(fs.existsSync(ms.ledgerPath)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(ms.ledgerPath, "utf-8"));
    expect(onDisk.objective).toBe("Ship the AME");
    expect(onDisk.units).toHaveLength(3);
    expect(onDisk.status).toBe(MISSION_STATUS.ACTIVE);
    expect(onDisk.planVersion).toBe(1);
  });

  it("reloads the exact state from disk (fresh session = zero loss)", () => {
    const a = mkStore();
    a.create({ objective: "Durability", plan: [{ title: "u1" }, { title: "u2" }] });
    a.startUnit("u001");
    a.completeUnit("u001", { ok: true });

    // simulate a brand-new process
    const b = mkStore();
    b.load();
    const brief = b.buildReentryBrief();
    expect(brief.objective).toBe("Durability");
    expect(brief.progress.done).toBe(1);
    expect(brief.cursor.unitId).toBe("u002");
  });

  it("rejects create() without an objective", () => {
    const ms = mkStore();
    expect(() => ms.create({ plan: [] })).toThrow(/objective is required/);
  });
});

describe("MissionStore — cursor & dependency-aware advance", () => {
  it("advances the cursor past a completed unit", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [{ title: "a" }, { title: "b" }, { title: "c" }] });
    expect(ms.getCursor().unitId).toBe("u001");
    ms.completeUnit("u001");
    expect(ms.getCursor().unitId).toBe("u002");
  });

  it("skips a unit whose dependency is not done (dependency-aware)", () => {
    const ms = mkStore();
    ms.create({
      objective: "x",
      plan: [
        { id: "a", title: "a" },
        { id: "b", title: "b", dependsOn: ["c"] }, // b needs c first
        { id: "c", title: "c" },
      ],
    });
    // after completing a, next runnable must be c (b is blocked by dep c)
    ms.completeUnit("a");
    expect(ms.nextRunnable().id).toBe("c");
  });

  it("returns null nextRunnable when the plan is drained", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [{ id: "a", title: "a" }] });
    ms.completeUnit("a");
    expect(ms.nextRunnable()).toBeNull();
    expect(ms.getCursor().unitId).toBeNull();
  });
});

describe("MissionStore — unit state machine", () => {
  it("park() sets aside a unit and keeps going (does NOT block the mission)", () => {
    const ms = mkStore();
    ms.create({
      objective: "x",
      plan: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
      ],
    });
    ms.startUnit("a");
    ms.parkUnit("a", "waiting on external API");
    const u = ms._data.units.find((x) => x.id === "a");
    expect(u.status).toBe(UNIT_STATUS.PARKED);
    expect(u.blockers[0].reason).toMatch(/external API/);
    // cursor moved on to b — parked work does not stall the mission
    expect(ms.getCursor().unitId).toBe("b");
  });

  it("block() records the reason and advances", () => {
    const ms = mkStore();
    ms.create({
      objective: "x",
      plan: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
      ],
    });
    ms.blockUnit("a", "needs a decision");
    expect(ms._data.units.find((x) => x.id === "a").status).toBe(UNIT_STATUS.BLOCKED);
    expect(ms.getCursor().unitId).toBe("b");
  });

  it("review() marks a result ready for the human", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [{ id: "a", title: "a" }] });
    ms.reviewUnit("a", { draft: "done" });
    const brief = ms.buildReentryBrief();
    expect(brief.awaitingReview).toContain("a");
  });

  it("increments attempts on each startUnit", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [{ id: "a", title: "a" }] });
    ms.startUnit("a");
    ms.startUnit("a");
    expect(ms._data.units.find((x) => x.id === "a").attempts).toBe(2);
  });
});

describe("MissionStore — single-runner lock", () => {
  it("acquires when free and reports locked", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [] });
    const r = ms.acquireLock();
    expect(r.ok).toBe(true);
    expect(ms.isLocked()).toBe(true);
  });

  it("DENIES a second live holder (kills parallel-tick races)", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [] });
    // simulate another live process holding the lock (our own pid is alive)
    fs.writeFileSync(ms.lockPath, JSON.stringify({ owner: "other", pid: process.pid, at: Date.now() }));
    const r = ms.acquireLock();
    expect(r.ok).toBe(false);
    expect(r.holder.owner).toBe("other");
  });

  it("RECLAIMS a stale lock (crash-safe)", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [] });
    // deadly-old lock
    fs.writeFileSync(ms.lockPath, JSON.stringify({ owner: "dead", pid: process.pid, at: 0 }));
    const r = ms.acquireLock();
    expect(r.ok).toBe(true);
  });

  it("releases only if we own it", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [] });
    fs.writeFileSync(ms.lockPath, JSON.stringify({ owner: "other", pid: 999999, at: Date.now() }));
    expect(ms.releaseLock(false)).toBe(false); // not ours
    expect(ms.releaseLock(true)).toBe(true); // force
    expect(ms.isLocked()).toBe(false);
  });
});

describe("MissionStore — replan versioning & journal", () => {
  it("applyReplan bumps the version and records rationale", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [{ id: "a", title: "a" }] });
    ms.applyReplan((units) => {
      units.push({ id: "b", title: "b" }); // INSERT operator
      return units;
    }, "discovered new work");

    expect(ms._data.planVersion).toBe(2);
    const journal = ms.readJournal();
    const replan = journal.find((j) => j.type === "replan");
    expect(replan).toBeTruthy();
    expect(replan.rationale).toBe("discovered new work");
    expect(replan.after).toContain("b");
  });

  it("journal is append-only and records lifecycle events", () => {
    const ms = mkStore();
    ms.create({ objective: "x", plan: [{ id: "a", title: "a" }] });
    ms.startUnit("a");
    ms.completeUnit("a");
    const types = ms.readJournal().map((j) => j.type);
    expect(types).toContain("mission-created");
    expect(types).toContain("unit-start");
    expect(types).toContain("unit-done");
  });
});

describe("MissionStore — re-entry brief (big picture)", () => {
  it("summarises progress, cursor, parked/blocked/review for a fresh session", () => {
    const ms = mkStore();
    ms.create({
      objective: "Long mission",
      plan: [
        { id: "a", title: "a" },
        { id: "b", title: "b" },
        { id: "c", title: "c" },
      ],
    });
    ms.completeUnit("a");
    ms.parkUnit("b", "later");

    const brief = ms.buildReentryBrief();
    expect(brief.progress.total).toBe(3);
    expect(brief.progress.done).toBe(1);
    expect(brief.parked).toContain("b");
    expect(brief.next).toMatchObject({ id: "c" });
  });
});

// ── [W-sweep 2026-11-09] silent-degrade surfaces: lock/journal failures must leave a trail ──
describe("MissionStore — silent degrade leaves a warn trail (W-sweep 2026-11-09)", () => {
  it("warns when a journal append fails and never throws (audit trail lost, mission unblocked)", () => {
    const ms = mkStore();
    ms.create({ objective: "o", plan: [{ id: "a", title: "a" }] });
    // journal.jsonl as a directory → appendFileSync fails (EISDIR)
    fs.rmSync(ms.journalPath, { force: true });
    fs.mkdirSync(ms.journalPath);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => ms._appendJournal({ type: "plan-v2", why: "test" })).not.toThrow();
    expect(warn).toHaveBeenCalled();
    const msg = warn.mock.calls.map((c) => String(c[0])).join(" ");
    expect(msg).toContain("journal append failed");
    expect(msg).toContain("audit trail");
    warn.mockRestore();
  });

  it("warns when acquiring an unreadable lock treats it as stale and reclaims (W297 audit trail)", () => {
    const ms = mkStore();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(ms.lockPath, "{not-valid-json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = ms.acquireLock("owner-a");
    expect(res.ok).toBe(true); // reclaim proceeds — behavior unchanged
    const msg = warn.mock.calls.map((c) => String(c[0])).join(" ");
    expect(msg).toContain("unreadable during acquire");
    expect(msg).toContain("reclaiming");
    warn.mockRestore();
  });

  it("warns when release falls through an unreadable lock and still removes it", () => {
    const ms = mkStore();
    fs.writeFileSync(ms.lockPath, "{garbage");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(ms.releaseLock(true)).toBe(true); // removes anyway — behavior unchanged
    const msg = warn.mock.calls.map((c) => String(c[0])).join(" ");
    expect(msg).toContain("unreadable during release");
    expect(msg).toContain("removing anyway");
    warn.mockRestore();
  });

  it("warns when the lock file cannot be unlinked (next acquire may see a stale lock)", () => {
    const ms = mkStore();
    ms.create({ objective: "o", plan: [{ id: "a", title: "a" }] });
    fs.writeFileSync(ms.lockPath, JSON.stringify({ owner: "me", pid: process.pid, at: Date.now() }));
    const spy = vi.spyOn(fs, "unlinkSync").mockImplementationOnce(() => {
      const e = new Error("EBUSY");
      e.code = "EBUSY";
      throw e;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(ms.releaseLock(false)).toBe(true); // still true — behavior unchanged
    const msg = warn.mock.calls.map((c) => String(c[0])).join(" ");
    expect(msg).toContain("could not be removed");
    expect(msg).toContain("stale lock");
    warn.mockRestore();
    spy.mockRestore();
  });
});
