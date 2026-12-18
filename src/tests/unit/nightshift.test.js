import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const root = (p) => path.resolve(process.cwd(), p);
const { shouldOffer, isQuietHour, nightKey, normaliseWorkItems, buildNightUnits, recordDecline } = require(
  root("src/runtime/nightshift/intake.js"),
);
const { buildDaybreak, unitLine } = require(root("src/runtime/nightshift/daybreak.js"));
const { createNightShift } = require(root("src/runtime/nightshift/index.js"));
const { MissionStore } = require(root("src/runtime/ame/mission-store.js"));
const { GATE } = require(root("src/runtime/ame/continuation-host.js"));

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    // Bounded: message only, never a stack. force:true already absorbs ENOENT;
    // anything reaching here is EPERM/EBUSY and must be visible, not swallowed.
    console.error(`[nightshift.test] teardown failed: ${e.message}`);
  }
});

const at = (h, m = 0) => new Date(2026, 9, 31, h, m); // 2026-10-31 local

describe("NightShift intake — guard rails", () => {
  it("never offers during quiet hours (00:00–07:00)", () => {
    expect(isQuietHour(at(3))).toBe(true);
    expect(isQuietHour(at(7))).toBe(false);
    const v = shouldOffer({ now: at(3), trigger: "goodnight", hasPendingWork: true });
    expect(v).toEqual({ offer: false, reason: "quiet-hours" });
  });

  it("explicit goodnight + pending work + preflight ok → offer", () => {
    const v = shouldOffer({ now: at(22), trigger: "goodnight", hasPendingWork: true });
    expect(v).toEqual({ offer: true, reason: "explicit" });
  });

  it("goodnight with nothing pending → no offer", () => {
    const v = shouldOffer({ now: at(22), trigger: "goodnight", hasPendingWork: false });
    expect(v.reason).toBe("nothing-pending");
  });

  it("goodnight with preflight failed → no offer", () => {
    const v = shouldOffer({
      now: at(22),
      trigger: "goodnight",
      hasPendingWork: true,
      preflightOk: false,
    });
    expect(v.reason).toBe("preflight-failed");
  });

  it("proactive idle offer only inside window (21:00–24:00) and once per night", () => {
    expect(shouldOffer({ now: at(15), trigger: "idle", hasPendingWork: true }).reason).toBe("outside-window");
    let state = {};
    const first = shouldOffer({ state, now: at(22), trigger: "idle", hasPendingWork: true });
    expect(first.offer).toBe(true);
    state = { lastOfferNight: nightKey(at(22)) };
    expect(shouldOffer({ state, now: at(23), trigger: "idle", hasPendingWork: true }).reason).toBe("already-offered");
  });

  it("decline mutes PROACTIVE offers until morning but explicit goodnight still works", () => {
    let state = recordDecline({}, at(22));
    const muted = shouldOffer({ state, now: at(23), trigger: "idle", hasPendingWork: true });
    expect(muted).toEqual({ offer: false, reason: "muted" });
    // explicit still honoured
    const explicit = shouldOffer({ state, now: at(23), trigger: "goodnight", hasPendingWork: true });
    expect(explicit).toEqual({ offer: true, reason: "explicit" });
    // tomorrow 09:00 proactive works again
    const nextDay = shouldOffer({
      state,
      now: new Date(2026, 10, 1, 21, 30),
      trigger: "idle",
      hasPendingWork: true,
    });
    expect(nextDay.reason).toBe("idle-window");
  });

  it("armed mission blocks every offer", () => {
    const v = shouldOffer({
      state: { activeMissionId: "ns-x" },
      now: at(22),
      trigger: "goodnight",
      hasPendingWork: true,
    });
    expect(v.reason).toBe("already-armed");
  });

  it("normaliseWorkItems dedupes by semanticKey; buildNightUnits chains sequentially", () => {
    const items = [
      { title: "A", semanticKey: "a" },
      { title: "A dup", semanticKey: "a" },
      { title: "B", semanticKey: "b" },
    ];
    const units = buildNightUnits(items);
    expect(units).toHaveLength(2);
    expect(units[0].id).toBe("n001-a");
    expect(units[0].dependsOn).toEqual([]);
    expect(units[1].id).toBe("n002-b");
    expect(units[1].dependsOn).toEqual(["n001-a"]);
    expect(normaliseWorkItems(items)).toHaveLength(2);
  });
});

describe("NightShift daybreak — morning report rendering", () => {
  it("renders per-unit lines for every status", () => {
    const mk = (status, note) => ({ id: status, title: status, status, note });
    expect(unitLine(mk("done"))).toContain("✅");
    expect(unitLine(mk("parked", "需要 API key"))).toContain("等你處理");
    expect(unitLine(mk("blocked"))).toContain("阻塞");
    expect(unitLine(mk("review"))).toContain("review");
    expect(unitLine(mk("running"))).toContain("未完");
    expect(unitLine(mk("pending"))).toContain("未開始");
  });

  it("no mission last night → ok:false one-liner", () => {
    const rep = buildDaybreak({ mission: null });
    expect(rep.ok).toBe(false);
    expect(rep.text).toContain("冇開通宵任務");
  });

  it("DRAFT mission → explicitly says nothing ran", () => {
    const rep = buildDaybreak({
      mission: { id: "ns-d", objective: "obj", status: "draft", units: [] },
    });
    expect(rep.text).toContain("DRAFT");
    expect(rep.text).toContain("通宵冇行過任何嘢");
  });

  it("completed mission → counts + evidence + session trail", () => {
    const rep = buildDaybreak({
      mission: {
        id: "ns-ok",
        objective: "通宵清單",
        status: "complete",
        units: [
          { id: "u1", title: "A", status: "done" },
          { id: "u2", title: "B", status: "parked", note: "等你" },
          { id: "u3", title: "C", status: "pending" },
        ],
      },
      sessionLog: [{ session: 1, decision: "stop-complete", summary: "2 done, 1 parked" }],
      evidence: { u1: "commit abc123" },
      now: at(7, 5),
    });
    expect(rep.ok).toBe(true);
    expect(rep.counts).toMatchObject({ done: 1, parked: 1, pending: 1, total: 3 });
    expect(rep.text).toContain("✅ 1/3 完成");
    expect(rep.text).toContain("commit abc123");
    expect(rep.text).toContain("Session 1 → complete");
    expect(rep.decisions).toHaveLength(1);
  });
});

describe("NightShift facade — offer → confirm → runAll → daybreak", () => {
  function mkNightShift(scanItems, runSessionImpl) {
    return createNightShift({
      missionsRoot: path.join(dir, "missions"),
      stateFile: path.join(dir, "nightshift-state.json"),
      scan: () => scanItems,
      run: () => {},
      now: () => at(22),
      scheduler: {
        idleMs: 0,
        sleep: async () => {},
        ...(runSessionImpl ? { runSession: runSessionImpl } : {}),
      },
    });
  }

  it("offer at 22:00 builds a valid chained plan + offer message", async () => {
    const ns = mkNightShift([
      { title: "Fix A", semanticKey: "fix-a" },
      { title: "Fix A again", semanticKey: "fix-a" }, // deduped
      { title: "Fix B", semanticKey: "fix-b" },
    ]);
    const off = await ns.offer({ trigger: "goodnight" });
    expect(off.offered).toBe(true);
    expect(off.reason).toBe("explicit");
    expect(off.message).toContain("今晚通宵清單");
    expect(off.message).toContain("1. Fix A");
    expect(off.plan.units).toHaveLength(2);
    expect(off.plan.units[1].dependsOn).toEqual([off.plan.units[0].id]);
    expect(ns._state().lastOfferNight).toBe("2026-10-31");
  });

  it("quiet hours → no offer", async () => {
    const ns = createNightShift({
      missionsRoot: path.join(dir, "missions"),
      stateFile: path.join(dir, "ns-state.json"),
      run: () => {},
      now: () => at(2),
    });
    const off = await ns.offer({ trigger: "goodnight" });
    expect(off.offered).toBe(false);
    expect(off.reason).toBe("quiet-hours");
  });

  it("confirm materialises an ACTIVE mission with its own dir + state armed", () => {
    const ns = mkNightShift([{ title: "Fix A", semanticKey: "fix-a" }]);
    const plan = {
      objective: "NightShift test",
      units: buildNightUnits([{ title: "Fix A", semanticKey: "fix-a" }]),
      ok: true,
      source: "nightshift",
    };
    const m = ns.confirm(plan);
    expect(m.status).toBe("active");
    expect(m.id).toMatch(/^ns-2026-10-31-/);
    expect(fs.existsSync(path.join(dir, "missions", m.id, "mission.json"))).toBe(true);
    expect(ns._state().activeMissionId).toBe(m.id);
  });

  it("end-to-end: offer → confirm → overnight run completes → daybreak counts + trail", async () => {
    const scanItems = [
      { title: "Fix A", semanticKey: "fix-a" },
      { title: "Fix B", semanticKey: "fix-b" },
    ];
    // Fake overnight session: mark every unit done on the ledger, report COMPLETE.
    const runSession = async ({ dir: mdir }) => {
      const p = path.join(mdir, "mission.json");
      const ledger = JSON.parse(fs.readFileSync(p, "utf8"));
      for (const u of ledger.units) u.status = "done";
      fs.writeFileSync(p, JSON.stringify(ledger));
      return {
        ran: true,
        result: "completed",
        unitsRun: ledger.units.length,
        gate: { gate: GATE.COMPLETE },
      };
    };
    const ns = mkNightShift(scanItems, runSession);

    const off = await ns.offer({ trigger: "goodnight" });
    expect(off.offered).toBe(true);
    const m = ns.confirm(off.plan);
    expect(m.status).toBe("active");

    const out = await ns.runAll();
    expect(out.ran).toBe(true);
    expect(out.stopped.decision).toBe("stop-complete");

    const db = await ns.daybreak();
    expect(db.ok).toBe(true);
    expect(db.counts).toMatchObject({ done: 2, total: 2 });
    expect(db.text).toContain("✅ 2/2 完成");
    expect(db.text).toContain("Session 1 → complete");
    expect(db.decisions).toHaveLength(1);
    // armed state cleared after daybreak
    expect(ns._state().activeMissionId).toBeUndefined();
  });

  it("decline persists mute; proactive idle then blocked, explicit still allowed", async () => {
    const ns = mkNightShift([{ title: "Fix A", semanticKey: "fix-a" }]);
    ns.decline();
    const off = await ns.offer({ trigger: "idle" });
    expect(off.offered).toBe(false);
    expect(off.reason).toBe("muted");
    const explicit = await ns.offer({ trigger: "goodnight" });
    expect(explicit.offered).toBe(true);
  });

  it("runAll without an armed mission → not-armed", async () => {
    const ns = mkNightShift([]);
    const out = await ns.runAll();
    expect(out).toEqual({ ran: false, reason: "not-armed" });
    const db = await ns.daybreak();
    expect(db.ok).toBe(false);
  });
});
