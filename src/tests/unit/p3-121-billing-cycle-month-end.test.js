import { mkTmpDir } from "../helpers/tmp-dir.js";
// p3-121-billing-cycle-month-end.test.js — the monthly cycle must not end at
// 00:00 on its last day.
//
// [P3-121 2026-10-31] `initUsageData()`/`resetMonthly()` stored the cycle end as
// `new Date(y, m+1, 0)` — the LAST DAY of the month at 00:00 local. On that day
// `now > cycleEnd` is therefore already true, so:
//   · the first `load()` of the month's last day archived the whole month and
//     zeroed `used` (budget resets a day early),
//   · `resetMonthly()` re-created the same already-expired boundary, so every
//     later load reset again — one bogus `history` row per load,
//   · per-thread attribution (`byThread`) was wiped with it.
// Live residue on GraceRoy (mini1, 2026-10-31):
//   latest history row = { cycleStart: 2026-09-30T12:48:19Z,
//                          cycleEnd:   2026-09-29T14:00:00Z, totalUsed: 0 }
//   — a cycle that starts AFTER it ends — and `history` had grown to 212.
// `tier2-thread-usage.test.js` failed on exactly this until the fix.
//
// Contract: the cycle ends at 23:59:59.999 LOCAL on its last day; files written
// by the old code (last day at 00:00) are read with that day projected to its
// end, so no migration is needed and no cycle ends early.

const assert = require("node:assert");
const path = require("path");
const os = require("os");
const fs = require("fs");

const TokenBudgetManager = require("../../billing/token-budget-manager");

const DAY = 24 * 60 * 60 * 1000;

const tmpDir = () => mkTmpDir("p3121-");

async function makeFile(dir, usage) {
  // First manager creates the file at the canonical location, then we replace it
  // with the exact bytes under test (no guessing at the path layout).
  const seed = new TokenBudgetManager({ dataDir: dir, tier: "power_user" });
  await seed.load();
  fs.writeFileSync(seed.usageFile, JSON.stringify(usage, null, 2));
  return seed.usageFile;
}

function loadFresh(dir) {
  return new TokenBudgetManager({ dataDir: dir, tier: "power_user" });
}

/** The instant the OLD code wrote: last day of `d`'s month at 00:00 local. */
function legacyEnd(d) {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0, 0, 0, 0, 0);
}

describe("P3-121 — the billing cycle ends at the END of its last day", () => {
  test("G1: a legacy file that ends TODAY is not expired yet", async () => {
    const dir = tmpDir();
    const now = new Date();
    const usage = {
      tier: "power_user",
      cycleStart: new Date(now.getFullYear(), now.getMonth(), 1).toISOString(),
      cycleEnd: legacyEnd(now).toISOString(), // month-end at 00:00, the old shape
      monthlyBudget: 500000,
      used: 274459961,
      byModel: { "glm-5.3": 274459961 },
      byRequestType: { roar_step: 0, direct: 274459961, short_circuit: 0, tool_call: 0 },
      byThread: {
        "topic-1": {
          tokens: 800,
          calls: 2,
          inputTokens: 650,
          outputTokens: 150,
          estCostUsd: 0,
          models: { "glm-5.3": 800 },
          firstSeen: Date.now(),
          lastSeen: Date.now(),
        },
      },
      history: [
        {
          cycleStart: "2026-09-01T00:00:00.000Z",
          cycleEnd: "2026-09-29T14:00:00.000Z",
          totalUsed: 1,
          monthlyBudget: 500000,
        },
      ],
    };
    await makeFile(dir, usage);

    const mgr = loadFresh(dir);
    await mgr.load();
    assert.strictEqual(mgr.usageData.used, 274459961, "the month's usage must survive its own last day");
    assert.strictEqual(mgr.usageData.history.length, 1, "no phantom cycle must be archived");
    assert.strictEqual(mgr.getThreadUsage("topic-1").tokens, 800, "per-thread attribution must survive too");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G2: a cycle that really ended last month still resets", async () => {
    const dir = tmpDir();
    const old = new Date(Date.now() - 40 * DAY);
    const usage = {
      tier: "power_user",
      cycleStart: new Date(old.getFullYear(), old.getMonth(), 1).toISOString(),
      cycleEnd: legacyEnd(old).toISOString(),
      monthlyBudget: 500000,
      used: 1234,
      byModel: { "glm-5.3": 1234 },
      byRequestType: { roar_step: 0, direct: 1234, short_circuit: 0, tool_call: 0 },
      history: [],
    };
    await makeFile(dir, usage);

    const mgr = loadFresh(dir);
    await mgr.load();
    assert.strictEqual(mgr.usageData.used, 0, "an expired cycle must still reset");
    assert.strictEqual(mgr.usageData.history.length, 1);
    assert.strictEqual(mgr.usageData.history[0].totalUsed, 1234, "the closing month must be archived, not dropped");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G3: a fresh cycle is stored with a boundary at 23:59:59.999 of its last day", async () => {
    const dir = tmpDir();
    const mgr = loadFresh(dir);
    await mgr.load();
    const end = new Date(mgr.usageData.cycleEnd);
    const lastDay = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate();
    assert.strictEqual(end.getDate(), lastDay, "cycle must end on the last day of the month");
    assert.strictEqual(end.getHours(), 23);
    assert.strictEqual(end.getMinutes(), 59);
    assert.strictEqual(end.getSeconds(), 59);
    assert.ok(end.getTime() > Date.now(), "a new cycle must not be born expired");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G4: after a reset, a second load does not reset again (no history growth)", async () => {
    const dir = tmpDir();
    const old = new Date(Date.now() - 70 * DAY);
    const usage = {
      tier: "power_user",
      cycleStart: new Date(old.getFullYear(), old.getMonth(), 1).toISOString(),
      cycleEnd: legacyEnd(old).toISOString(),
      monthlyBudget: 500000,
      used: 999,
      byModel: { "glm-5.3": 999 },
      byRequestType: { roar_step: 0, direct: 999, short_circuit: 0, tool_call: 0 },
      history: [],
    };
    await makeFile(dir, usage);

    const a = loadFresh(dir);
    await a.load();
    const histAfterFirst = a.usageData.history.length;
    await a.recordUsage(10, "glm-5.3", "direct", { threadId: "t" });

    const b = loadFresh(dir);
    await b.load();
    assert.strictEqual(b.usageData.history.length, histAfterFirst, "the reset cycle must not expire immediately");
    assert.strictEqual(b.usageData.used, 10, "usage recorded after the reset must survive the reload");
    assert.strictEqual(b.getThreadUsage("t").tokens, 10);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G5: a legacy file with no `history` key resets without throwing", async () => {
    const dir = tmpDir();
    const old = new Date(Date.now() - 100 * DAY);
    const usage = {
      tier: "power_user",
      cycleStart: new Date(old.getFullYear(), old.getMonth(), 1).toISOString(),
      cycleEnd: legacyEnd(old).toISOString(),
      monthlyBudget: 500000,
      used: 5,
      byModel: { "glm-5.3": 5 },
      byRequestType: { roar_step: 0, direct: 5, short_circuit: 0, tool_call: 0 },
    };
    await makeFile(dir, usage);

    const mgr = loadFresh(dir);
    await mgr.load();
    assert.strictEqual(mgr.usageData.used, 0);
    assert.ok(Array.isArray(mgr.usageData.history), "history must be created, not assumed");
    assert.strictEqual(mgr.usageData.history.length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("G6 (guard): a boundary later today still counts as inside the cycle", async () => {
    const dir = tmpDir();
    const now = new Date();
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const usage = {
      tier: "power_user",
      cycleStart: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString(),
      cycleEnd: endOfToday.toISOString(),
      monthlyBudget: 500000,
      used: 42,
      byModel: { "glm-5.3": 42 },
      byRequestType: { roar_step: 0, direct: 42, short_circuit: 0, tool_call: 0 },
      history: [],
    };
    await makeFile(dir, usage);
    const mgr = loadFresh(dir);
    await mgr.load();
    assert.strictEqual(mgr.usageData.used, 42);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
