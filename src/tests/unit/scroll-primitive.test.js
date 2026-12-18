/** scroll-primitive tests — L1 trusted-first / L2 fallback / L3 verify / L5 never-throw */
// [C944 2026-11-12] converted from node-style runner to vitest suite:
// assertion bodies are identical to the node version; the trailing process.exit
// tally is now a strict assert (fails === 0) plus a pinned total (10) so the
// suite cannot silently lose coverage. Node version ran green (9/9).
import { describe, it } from "vitest";
const assert = require("assert");
const { scroll } = require("../../tools/scroll-primitive");

describe("scroll-primitive — L1 trusted-first / L2 fallback / L3 verify / L5 never-throw", () => {
  it("L1/L2/L3/L5 contract suite (9 checks, verbatim from node-style runner)", async () => {
    const r = [];
    const ok = (n, c) => r.push([n, !!c]);
    // mock: dispatchMouseEvent works, scrollY changes by dy
    const mkRunner = (supportWheel, yMap) => ({
      dispatchMouseEvent: supportWheel
        ? async (ev) => {
            yMap.scrollY += ev.deltaY;
          }
        : undefined,
      evaluate: async (js) => {
        if (js === "window.scrollY") return yMap.scrollY;
        const m = js.match(/scrollBy\(0,(-?\d+)\)/);
        if (m) yMap.scrollY += Number(m[1]);
        if (js.includes("scrollTo(0,0)")) yMap.scrollY = 0;
        if (js.includes("document.body.scrollHeight")) yMap.scrollY = 5000;
        return yMap.scrollY;
      },
    });
    // L1: wheel path — down scrolls via mouseWheel (no scrollBy used)
    let a = { scrollY: 100 };
    const d1 = await scroll("down", mkRunner(true, a));
    ok("L1: down via wheel OK", d1.status === "OK" && d1.method === "mouseWheel" && a.scrollY === 400);
    // L1: up via wheel
    a = { scrollY: 400 };
    const d2 = await scroll("up", mkRunner(true, a));
    ok("L1: up via wheel OK", d2.status === "OK" && d2.method === "mouseWheel" && a.scrollY === 100);
    // L2: no dispatchMouseEvent -> scrollBy fallback
    a = { scrollY: 0 };
    const d3 = await scroll("down", mkRunner(false, a));
    ok("L2: fallback scrollBy OK", d3.status === "OK" && d3.method === "scrollBy" && a.scrollY === 300);
    // L1: top -> scrollTo anchor
    a = { scrollY: 800 };
    const d4 = await scroll("top", mkRunner(true, a));
    ok("L1: top via scrollTo OK", d4.status === "OK" && d4.method === "scrollTo" && a.scrollY === 0);
    // L1: bottom
    a = { scrollY: 10 };
    const d5 = await scroll("bottom", mkRunner(true, a));
    ok("L1: bottom via scrollTo OK", d5.status === "OK" && a.scrollY === 5000);
    // L3: no movement -> FAIL with evidence
    a = { scrollY: 200 };
    const d6 = await scroll("down", mkRunner(true, a)); // mock adds 300 -> moves. force no-move:
    const stuck = { scrollY: 200, dispatchMouseEvent: async () => {}, evaluate: async (js) => 200 };
    const d7 = await scroll("down", stuck);
    ok("L3: no delta -> FAIL", d7.status === "FAIL" && d7.detail === "no-scroll-delta");
    // L3: noop at boundary (top at 0) -> OK noop-at-boundary
    a = { scrollY: 0 };
    const zero = mkRunner(true, a);
    // deltaY -999999 clamps? mock just adds negative; simulate browser clamp:
    const clamp = {
      dispatchMouseEvent: async (ev) => {
        a.scrollY = Math.max(0, a.scrollY + ev.deltaY);
      },
      evaluate: async (js) => a.scrollY,
    };
    const d8 = await scroll("top", clamp);
    ok("L3: top at 0 -> noop-at-boundary", d8.status === "OK" && d8.detail === "noop-at-boundary");
    // L5: runner throws inside wheel -> L1->L2 fallback path, never-throw escape, structured FAIL
    const boom = await scroll("down", {
      dispatchMouseEvent: async () => {
        throw new Error("boom");
      },
      evaluate: async () => 0,
    });
    ok("L5: wheel throw -> graceful fallback, FAIL structured (no escape)", boom.status === "FAIL");
    // no-runner -> FAIL
    const d9 = await scroll("down", null);
    ok("L5: no runner -> FAIL", d9.status === "FAIL" && d9.detail === "no-runner");
    const fails = r.filter(([, c]) => !c).length;
    // pinned: exactly 9 checks; any drift in coverage count is a failure
    assert.strictEqual(r.length, 9, `expected 9 checks, got ${r.length}`);
    assert.strictEqual(
      fails,
      0,
      `failed checks: ${r
        .filter(([, c]) => !c)
        .map(([n]) => n)
        .join("; ")}`,
    );
  });
});
