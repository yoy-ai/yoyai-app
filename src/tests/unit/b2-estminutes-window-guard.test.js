/**
 * b2-estminutes-window-guard.test.js â€” [B2 fix 2026-11-02]
 *
 * Guards the two halves of the estMinutes fit-gate fix:
 *  (1) the MINIMAL tick invocation (no windowMs) must still arm the gate â€”
 *      a 45-min unit is deferred, an 8-min unit runs. Before the fix
 *      windowMs == null meant "every unit fits", so a 10-min tick would claim
 *      a 45-min unit, die at the window edge, and re-open the claimâ†’dieâ†’stale
 *      loop.
 *  (2) fit-first tiebreaker: at equal attempt cost the unit that fits the
 *      window outranks a longer one, instead of "newest wins".
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
// globals: true in vitest.config.js — describe/it/expect/beforeEach/afterEach are injected

const ROOT = path.join(__dirname, "..", "..", "..");
const { scanRunnableWork } = require(path.join(ROOT, "src/runtime/ame/ame-tick-entry.js"));
const { MissionStore } = require(path.join(ROOT, "src/runtime/ame/mission-store.js"));

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ame-b2-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function seed(id, units) {
  const dir = path.join(tmp, id);
  fs.mkdirSync(dir, { recursive: true });
  const st = new MissionStore({ dir, id });
  st.create({
    objective: "b2 guard mission",
    plan: units.map((u) => ({
      id: u.id,
      title: u.id,
      ...(u.estMinutes != null ? { estMinutes: u.estMinutes } : {}),
    })),
  });
  return dir;
}

describe("B2 estMinutes window fix", () => {
  it("default window: no windowMs passed => 45-min unit deferred", () => {
    seed("m-big", [{ id: "u1", estMinutes: 45 }]);
    const r = scanRunnableWork(tmp); // NO windowMs â€” the production minimal form
    expect(r.runnable).toBe(false);
    expect(String(r.reason)).toMatch(/window-deferred/);
  });

  it("default window: 8-min unit IS runnable without explicit windowMs", () => {
    seed("m-small", [{ id: "u1", estMinutes: 8 }]);
    const r = scanRunnableWork(tmp);
    expect(r.runnable).toBe(true);
    expect(r.next && r.next.id).toBe("u1");
  });

  it("fit-first tiebreaker: equal attempts => smaller estMinutes outranks larger", () => {
    seed("m-a", [{ id: "big", estMinutes: 30 }]);
    seed("m-b", [{ id: "small", estMinutes: 5 }]);
    const r = scanRunnableWork(tmp, { windowMs: 60 * 60 * 1000 }); // both fit
    expect(r.runnable).toBe(true);
    expect(r.missionId).toBe("m-b");
  });

  it("explicit windowMs=Infinity opts out of gating entirely", () => {
    seed("m-any", [{ id: "u1", estMinutes: 600 }]);
    const r = scanRunnableWork(tmp, { windowMs: Infinity });
    expect(r.runnable).toBe(true);
  });
});
