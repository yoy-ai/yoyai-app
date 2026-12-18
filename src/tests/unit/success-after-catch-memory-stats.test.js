/**
 * [2026-11-24 scan-success-after-catch] memory-stats: a forced DCI getStats()
 * failure used to be swallowed by a bare `console.warn` and the handler still
 * answered `{ success: true, sessionCount: 0, factCount: 0, totalSizeMB: 0 }`
 * with NO error signal — a read failure presented to the user as an
 * authoritative "you have no memories". App-level: real register(), real
 * handler, injected deps. The failure is FORCED, the returned value is read.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const knowledge = require("../../ipc/knowledge-handlers");

function handlerFor(deps) {
  const handlers = new Map();
  knowledge.register({ handle: (ch, fn) => handlers.set(ch, fn) }, deps);
  const fn = handlers.get("memory-stats");
  if (typeof fn !== "function") throw new Error("memory-stats handler was not registered");
  return fn;
}

describe("memory-stats — a DCI stats failure must not answer success:true with a false zero", () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "mem-stats-sac-"));

  it("surfaces a forced getStats() throw instead of reporting success", async () => {
    const res = await handlerFor({
      getDATA_DIR: () => tmpData,
      getMemorySystem: () => ({
        getStats: () => {
          throw new Error("DCI store locked (forced by test)");
        },
      }),
    })();

    expect(res.success).toBe(false);
    expect(res.degraded).toBe(true);
    expect(String(res.statsError)).toContain("DCI store locked");
  });

  it("control: a healthy getStats() still answers success:true with the real numbers", async () => {
    const res = await handlerFor({
      getDATA_DIR: () => tmpData,
      getMemorySystem: () => ({
        getStats: async () => ({ sessionCount: 7, factCount: 42, totalSizeMB: 1.5 }),
      }),
    })();

    expect(res.success).toBe(true);
    expect(res.sessionCount).toBe(7);
    expect(res.factCount).toBe(42);
    expect(res.degraded).toBeFalsy();
    expect(res.statsError).toBeFalsy();
  });
});
