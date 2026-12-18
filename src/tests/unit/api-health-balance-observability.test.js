/**
 * api-health silent-catch observability pins (Eric Chan, 2026-11-09)
 *
 * The 2026-11-09 silent-catch sweep made balance-probe failures observable
 * (logger.debug) while preserving every existing contract. These pins guard
 * BOTH halves: the diagnostic trail must appear, AND the fail-open contract
 * (status 0 / body null) must never change — otherwise a "fixed" probe would
 * start crashing checkKey or inventing balances.
 *
 * NOTE (module identity): this file is deliberately CommonJS. The production
 * module loads the logger via require(); stubbing an ESM-imported logger copy
 * would test a different module instance and silently pass nothing (found the
 * hard way when the first version of this file went 0-for-4).
 */
const balanceFamily = require("../../runtime/sdk/api-health-monitor-balance-family.js");
const logger = require("../../runtime/logger.js");

const { _balFetch, _balDeepSeek } = balanceFamily;

function collectDebug() {
  const lines = [];
  const orig = logger.debug;
  logger.debug = (...args) => lines.push(args.join(" "));
  return { lines, restore: () => (logger.debug = orig) };
}

describe("balance probe observability pins (2026-11-09 silent-catch sweep)", () => {
  it("fetch throw leaves a debug trail and still resolves { status: 0 }", async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => {
      throw new Error("ECONNREFUSED probe-pin");
    };
    const { lines, restore } = collectDebug();
    try {
      const r = await _balFetch("https://api.deepseek.com/user/balance", {}, null, 2000);
      expect(r.status).toBe(0);
      expect(r.ok).toBe(false);
      expect(r.body).toBeNull();
      expect(r.text).toBe("");
      expect(lines.some((l) => l.includes("balance probe fetch failed"))).toBe(true);
      expect(lines.some((l) => l.includes("ECONNREFUSED probe-pin"))).toBe(true);
    } finally {
      restore();
      global.fetch = originalFetch;
    }
  });

  it("abort (timeout) is labelled as timeout/abort, not a raw error dump", async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => {
      const e = new Error("This operation was aborted");
      e.name = "AbortError";
      throw e;
    };
    const { lines, restore } = collectDebug();
    try {
      const r = await _balFetch("https://api.deepseek.com/user/balance", {}, null, 2000);
      expect(r.status).toBe(0);
      expect(lines.some((l) => l.includes("timeout/abort"))).toBe(true);
    } finally {
      restore();
      global.fetch = originalFetch;
    }
  });

  it("non-JSON body leaves a bounded sample trail and still yields body null", async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: async () => "<html><body>gateway maintenance page</body></html>",
    });
    const { lines, restore } = collectDebug();
    try {
      const r = await _balFetch("https://api.deepseek.com/user/balance", {}, null, 2000);
      expect(r.status).toBe(200);
      expect(r.ok).toBe(true);
      expect(r.body).toBeNull(); // contract unchanged: parse failure degrades to null
      expect(r.text).toContain("maintenance");
      expect(lines.some((l) => l.includes("balance probe body not JSON"))).toBe(true);
      // Bounded sample: the HTML must appear, but truncated (no full page dump).
      const sampleLine = lines.find((l) => l.includes("body not JSON"));
      expect(sampleLine.length).toBeLessThan(300);
    } finally {
      restore();
      global.fetch = originalFetch;
    }
  });

  it("end-to-end: _balDeepSeek over a throwing network still returns null (never a fake balance)", async () => {
    const originalFetch = global.fetch;
    global.fetch = async () => {
      throw new Error("ENETDOWN probe-pin");
    };
    const { lines, restore } = collectDebug();
    try {
      const r = await _balDeepSeek("sk-pin", null, 2000);
      expect(r).toBeNull();
      expect(lines.some((l) => l.includes("balance probe fetch failed"))).toBe(true);
    } finally {
      restore();
      global.fetch = originalFetch;
    }
  });
});
