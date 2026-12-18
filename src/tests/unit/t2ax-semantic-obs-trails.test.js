/**
 * [T2-AX 2026-11-15] Observability-trail pins for semantic.js + semantic-optimize.js.
 *
 * Audit context (Eric's machine, vectors/ = 10G, 96% LanceDB version garbage):
 * the #3078 retention hook was merged 16:49 but the app had started 14:04 —
 * the running process never loaded it, and NOTHING in the logs said so. Two
 * silent-failure shapes from that audit are pinned here:
 *
 * 1. _heapUsedPct()'s empty catch returned 0 with no trail — 0% reads as
 *    "no memory pressure", so the RAM governor is BLIND while the heap climbs.
 *    Pin: memoryUsage() throwing must produce exactly ONE warn per process
 *    (bounded), and still return 0 (fallback behaviour unchanged).
 * 2. startOptimizeSchedule() armed-or-disabled silently. Pin: arming must log
 *    an ARMED line (timestamp-anchored evidence), and a disabled schedule must
 *    warn that versions grow unbounded — never silence.
 */
const path = require("path");

const MOD = path.resolve(__dirname, "../../memory-dci-pure/semantic-optimize.js");
const HOST = path.resolve(__dirname, "../../memory-dci-pure/semantic.js");

function freshModule(modPath, env = {}) {
  const keys = ["YOY_SEMANTIC_OPTIMIZE_DAYS", "YOY_SEMANTIC_OPTIMIZE_HOURS", "YOY_SEMANTIC_OPTIMIZE_FIRST_MS"];
  const saved = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  Object.assign(process.env, env);
  delete require.cache[require.resolve(modPath)];
  const m = require(modPath);
  if (m.stopOptimizeSchedule) m.stopOptimizeSchedule();
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  return m;
}

function collectWarns() {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.map(String).join(" "));
  return { lines, restore: () => (console.warn = orig) };
}

describe("[T2-AX] semantic observability trails", () => {
  test("heap-pct catch is BOUNDED: exactly one warn per process, fallback 0 kept", () => {
    const host = freshModule(HOST);
    const realMemUsage = process.memoryUsage;
    process.memoryUsage = () => {
      throw new Error("simulated memoryUsage failure");
    };
    const w = collectWarns();
    try {
      const a = host._heapUsedPct();
      const b = host._heapUsedPct();
      expect(a).toBe(0); // fallback behaviour unchanged
      expect(b).toBe(0);
      expect(w.lines.length).toBe(1); // bounded: never per-tick spam (2s tick)
      expect(w.lines[0]).toMatch(/RAM governor BLIND|memoryUsage\(\) failed/);
    } finally {
      w.restore();
      process.memoryUsage = realMemUsage;
    }
  });

  test("optimize schedule arming leaves an ARMED trail with interval + retention", () => {
    const mod = freshModule(MOD, { YOY_SEMANTIC_OPTIMIZE_DAYS: "7", YOY_SEMANTIC_OPTIMIZE_HOURS: "24" });
    const infos = [];
    const log = { info: (m) => infos.push(m), warn: () => {}, debug: () => {}, error: () => {} };
    const armed = mod.startOptimizeSchedule(log, { optimizeNow: async () => [] });
    try {
      expect(armed).toBe(true);
      expect(infos.some((m) => /ARMED/.test(m))).toBe(true);
      expect(infos.some((m) => /retention 7d/.test(m))).toBe(true);
    } finally {
      mod.stopOptimizeSchedule();
    }
  });

  test("disabled schedule WARNS about unbounded versions — never silent", () => {
    const mod = freshModule(MOD, { YOY_SEMANTIC_OPTIMIZE_DAYS: "0" });
    const warns = [];
    const log = { info: () => {}, warn: (m) => warns.push(m), debug: () => {}, error: () => {} };
    const armed = mod.startOptimizeSchedule(log, {});
    expect(armed).toBe(false);
    expect(warns.some((m) => /DISABLED/.test(m))).toBe(true);
    mod.stopOptimizeSchedule();
  });
});
