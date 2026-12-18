/**
 * bu-u9-cdp-settle-v2.test.js — [BU-gap U9] G7 network-idle precision + G9 provenance.
 * BU mirror: per-frame in-flight tracking + OOP iframe awareness. YOY additive
 * in-place v2: Phase A gains a document.readyState 'loading' penalty; Phase B
 * adds iframe count to node count. NET_POLLS=5 / exports / signatures UNCHANGED
 * (w116 B12-B17 behavioural pins must stay green alongside these).
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const settleMod = require("../../tools/cdp-settle.js");
const { settleBeforeAction, NET_POLLS, NET_GAP_MS, DOM_POLLS, DOM_GAP_MS } = settleMod;
const cdpState = require("../../tools/cdp-state.js");

const { readFileSync } = require("node:fs");

const makeRuntime = (seq) => {
  const calls = [];
  let i = 0;
  return {
    calls,
    evaluate: async (opts) => {
      calls.push(opts.expression);
      const v = seq[Math.min(i, seq.length - 1)];
      i += 1;
      return { result: { value: v } };
    },
  };
};

beforeEach(() => {
  cdpState.set("_cdpRuntime", null);
});

describe("U9 v2 settle enhancements", () => {
  it("U9a Phase A expression includes the readyState loading penalty", async () => {
    const rt = makeRuntime([5, 5, 5, 5, 5]);
    cdpState.set("_cdpRuntime", rt);
    await settleBeforeAction(2000);
    expect(rt.calls[0]).toContain("document.readyState === 'loading'");
    expect(rt.calls[0]).toContain("getEntriesByType('resource')");
  });

  it("U9b Phase A: a page STILL loading keeps polling (penalty blocks early quiet)", async () => {
    // stable counts + loading penalty (1e6) → count never stable → NET_POLLS cap
    const rt = makeRuntime([1000000, 1000000, 1000000, 1000000, 1000000]);
    cdpState.set("_cdpRuntime", rt);
    await settleBeforeAction(2000, { domStable: false });
    const netCalls = rt.calls.filter((c) => c.includes("getEntriesByType")).length;
    expect(netCalls).toBeGreaterThanOrEqual(2);
  });

  it("U9c Phase B expression includes iframe count", async () => {
    const rt = makeRuntime([1, 1, 10, 10]);
    cdpState.set("_cdpRuntime", rt);
    await settleBeforeAction(2000);
    const domCall = rt.calls.find((c) => c.includes("getElementsByTagName"));
    expect(domCall).toBeTruthy();
    expect(domCall).toContain("querySelectorAll('iframe')");
  });

  it("U9d settle never throws even when evaluate explodes mid-phase (B16 contract preserved)", async () => {
    cdpState.set("_cdpRuntime", {
      evaluate: async () => {
        throw new Error("boom");
      },
    });
    // 2026-12-07: the barrier now reports what it did ({settled,ms}); "never throws" is the
    // contract, not "returns undefined". An exploding sensor must still resolve.
    const r = await settleBeforeAction(300);
    expect(r).toBeTruthy();
    expect(typeof r.ms).toBe("number");
  });

  it("U9e exported constants — counts unchanged, gaps retuned from measurement (2026-12-07)", () => {
    // Boss 2026-12-07: "check with data what the best setting is." ops/settle-bench.js measured
    // 400/300ms gaps at mean 1646ms/p50 1925ms versus 583/319ms for the same rule at ~120ms —
    // equal safety, ~3x faster. Sample COUNTS still bound the loop (5 and 4).
    expect(NET_POLLS).toBe(5);
    expect(NET_GAP_MS).toBe(120);
    expect(DOM_POLLS).toBe(4);
    expect(DOM_GAP_MS).toBe(120);
  });

  it("U9f G9 provenance — every constant carries an annotated rationale", () => {
    const src = readFileSync(new URL("../../tools/cdp-settle.js", import.meta.url)).toString();
    expect(src).toContain("[BU-gap U9 / G9 provenance]");
    // The historical values must remain documented — the retune cites them by number.
    expect(src).toContain("(400/300)");
    expect(src).toContain("was 400 pre-measurement");
    expect(src).toContain("was 300");
  });
});
