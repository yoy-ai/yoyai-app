/**
 * [LaneB b19 2026-11-09] Pin tests — aco + agent-helpers silent-catch fixes (Bible §5).
 *
 * Pins:
 *   1. aco.offloadOversizeMessage: an oversize message whose artifact write FAILS
 *      must be counted + warned ONCE and still degrade to the documented
 *      last-resort head+tail truncation (fail-open: truncated:true,
 *      offloaded:false, artifactPath:null — shape unchanged). A healthy write
 *      stays warn-free and offloads (zero visibility tax); a small message
 *      never touches the counter.
 *   2. agent-helpers.buildCascadeSkipSet: when the failover classifier module
 *      is unavailable, quota classification degrades to the narrow inline
 *      probe — counted + warned once, fail-open unchanged: a terminal-quota
 *      error still parks the entry; a non-quota error returns the skip set
 *      untouched. Healthy classifier path stays counter-free.
 *
 * Only I/O boundaries are stubbed (fs write, Module._load for the failover
 * require); no source seams beyond the additive __laneB* counter getters.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import Module from "node:module";

const aco = require("../../runtime/sdk/aco.js");
const ah = require("../../runtime/sdk/agent-helpers.js");

const stderrWrites = [];
let stderrSpy;
let consoleWarnSpy;

beforeEach(() => {
  aco.__laneBResetOversizeCounters();
  ah.__laneBResetFailoverClassifierCounters();
  stderrWrites.length = 0;
  stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderrWrites.push(String(chunk));
    return true;
  });
  consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const stderrText = () => stderrWrites.join("");

describe("[LaneB b19] aco.offloadOversizeMessage — oversize artifact write failure", () => {
  it("T1: write failure ⇒ counted + warn-once + last-resort truncation (fail-open shape pinned)", () => {
    const budgetChars = 10_000; // maxSingle = 4500
    const bigText = "x".repeat(5_000);
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => {
      const e = new Error("EACCES: permission denied");
      e.code = "EACCES";
      throw e;
    });

    const r1 = aco.offloadOversizeMessage(bigText, budgetChars, "/tmp/laneb-test-artifacts");
    // Fail-open pin: documented last-resort head+tail cut, never a throw.
    expect(r1.truncated).toBe(true);
    expect(r1.offloaded).toBe(false);
    expect(r1.artifactPath).toBe(null);
    expect(r1.originalChars).toBe(5_000);

    let c = aco.__laneBOversizeCounters();
    expect(c.writeFailures).toBe(1);
    expect(c.warned).toBe(true);
    expect(stderrText()).toMatch(/oversize artifact write failed \(EACCES\)/);

    // warn-once: second failure counts but never warns again.
    stderrWrites.length = 0;
    const r2 = aco.offloadOversizeMessage(bigText, budgetChars, "/tmp/laneb-test-artifacts");
    expect(r2.truncated).toBe(true);
    c = aco.__laneBOversizeCounters();
    expect(c.writeFailures).toBe(2);
    expect(stderrText()).not.toMatch(/oversize artifact write failed/);
  });

  it("T2: healthy artifact write ⇒ offloaded, counter untouched, no warn (zero visibility tax)", () => {
    const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "laneb-aco-"));
    const budgetChars = 10_000;
    const bigText = "y".repeat(5_000);

    const r = aco.offloadOversizeMessage(bigText, budgetChars, dir);
    expect(r.offloaded).toBe(true);
    expect(r.truncated).toBe(false);
    expect(r.artifactPath).toMatch(/oversize-/);
    expect(fs.readFileSync(r.artifactPath, "utf8")).toBe(bigText); // zero loss

    const c = aco.__laneBOversizeCounters();
    expect(c.writeFailures).toBe(0);
    expect(c.warned).toBe(false);
    expect(stderrText()).not.toMatch(/oversize artifact write failed/);
  });

  it("T3: small message ⇒ verbatim pass-through, counter untouched", () => {
    const r = aco.offloadOversizeMessage("hello", 10_000, "/tmp/laneb-test-artifacts");
    expect(r.text).toBe("hello");
    expect(r.truncated).toBe(false);
    expect(r.offloaded).toBe(false);
    expect(aco.__laneBOversizeCounters().writeFailures).toBe(0);
  });
});

describe("[LaneB b19] agent-helpers.buildCascadeSkipSet — failover classifier degradation", () => {
  const failedEntry = { provider: "zai", key: "test-key-123" };

  const withFailoverUnavailable = (fn) => {
    const origLoad = Module._load;
    const spy = vi.spyOn(Module, "_load").mockImplementation((request, ...rest) => {
      if (request === "../../ai/failover") {
        throw new Error("failover module unavailable (test)");
      }
      return origLoad.call(Module, request, ...rest);
    });
    try {
      fn();
    } finally {
      spy.mockRestore();
    }
  };

  it("T4: terminal-quota error + classifier unavailable ⇒ inline probe still parks the entry (fail-open), counted + warn-once", () => {
    let result;
    withFailoverUnavailable(() => {
      result = ah.buildCascadeSkipSet({
        failedEntry,
        apiKeys: [failedEntry],
        error: new Error("Insufficient balance on this account"),
      });
    });
    expect(result instanceof Set).toBe(true);
    expect(result.has(failedEntry)).toBe(true);

    let c = ah.__laneBFailoverClassifierCounters();
    expect(c.failures).toBe(1);
    expect(c.warned).toBe(true);
    const warns = consoleWarnSpy.mock.calls.map((a) => String(a[0]));
    expect(warns.some((w) => /failover classifier unavailable/.test(w))).toBe(true);

    // warn-once + counter keeps counting on the next degraded call.
    withFailoverUnavailable(() => {
      result = ah.buildCascadeSkipSet({
        prevSkip: null,
        failedEntry,
        apiKeys: [failedEntry],
        error: new Error("please recharge to continue"),
      });
    });
    c = ah.__laneBFailoverClassifierCounters();
    expect(c.failures).toBe(2);
    const classifierWarns = consoleWarnSpy.mock.calls
      .map((a) => String(a[0]))
      .filter((w) => /failover classifier unavailable/.test(w));
    expect(classifierWarns.length).toBe(1);
  });

  it("T5: non-quota error + classifier unavailable ⇒ skip set returned, no parking (fail-open pinned)", () => {
    let result;
    withFailoverUnavailable(() => {
      result = ah.buildCascadeSkipSet({
        failedEntry,
        apiKeys: [failedEntry],
        error: new Error("socket hang up — transient network blip"),
      });
    });
    expect(result instanceof Set).toBe(true);
    expect(result.has(failedEntry)).toBe(true);
    const parkedWarns = consoleWarnSpy.mock.calls.map((a) => String(a[0])).filter((w) => /Parked key/.test(w));
    expect(parkedWarns.length).toBe(0);
    expect(ah.__laneBFailoverClassifierCounters().failures).toBe(1);
  });

  it("T6: healthy classifier path ⇒ counter untouched, no classifier warn (zero visibility tax)", () => {
    const result = ah.buildCascadeSkipSet({
      failedEntry,
      apiKeys: [failedEntry],
      error: new Error("500 Internal Server Error"),
    });
    expect(result.has(failedEntry)).toBe(true);
    const c = ah.__laneBFailoverClassifierCounters();
    expect(c.failures).toBe(0);
    expect(c.warned).toBe(false);
  });
});
