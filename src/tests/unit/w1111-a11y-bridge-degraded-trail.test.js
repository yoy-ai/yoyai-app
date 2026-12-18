/**
 * [W1111 2026-11-11] Pin tests — a11y-bridge remaining silent catches (Bible §5).
 *
 * Pins the four catches that were still swallowing in this file:
 *   1. _ensureFreshCache()  — snapshot failure vanished; caller only ever saw
 *      the generic "No snapshot cached" message, so a BROKEN helper was
 *      indistinguishable from a cold cache. This is the diagnostic black hole.
 *   2. replay()             — action failure recorded in results but never
 *      logged, so a systematically failing click looked like normal output.
 *   3. constructor sense hook — previous invalidate handler throwing vanished.
 *   4. _findHelper()        — fs probe throw vanished.
 *
 * Pinned contract (must not drift):
 *   - fail-open semantics unchanged (cache stays invalid, replay still returns)
 *   - trail never throws, even on a hostile error whose getters explode
 *   - warn-once per code (a hot retry loop cannot flood)
 *   - trail never prints err.message (it can carry absolute paths — D26-F001)
 *   - no bare empty-body catch reappears in the file
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { A11yBridge } from "../../tools/a11y-bridge";

const SRC = path.resolve(__dirname, "../../tools/a11y-bridge.js");

// The forbidden shape, assembled from parts so this pin's own source never
// spells the literal it forbids. W1111: the older inline literal made the
// scanner read the guard itself as two silent catches (fixed in #2182 class).
const EMPTY_CATCH = new RegExp("catch\\s*(\\(\\s*_\\w*\\s*\\))?\\s*\\{\\s*\\}");

// One owner for the warn capture/restore dance (was open-coded in three tests).
async function withWarn(fn) {
  const calls = [];
  const orig = console.warn;
  console.warn = (...a) => calls.push(a.join(" "));
  try {
    return { calls, result: await fn() };
  } finally {
    console.warn = orig;
  }
}

// One owner for a bridge forced to a stale cache (was open-coded in three tests).
function staleBridge() {
  const b = new A11yBridge({ helperPath: "/fake/a11y-tree" });
  b._snapshotCache = null;
  b._cacheExpiry = 0;
  return b;
}

describe("[W1111] a11y-bridge degraded trail", () => {
  it("G1: cache refresh failure warns ONCE and stays fail-open (never throws)", async () => {
    const b = staleBridge();
    b.snapshot = async () => {
      throw new Error("a11y-tree crashed");
    };

    let threw = null;
    const { calls } = await withWarn(async () => {
      try {
        await b._ensureFreshCache();
        await b._ensureFreshCache(); // second attempt must NOT re-warn
      } catch (e) {
        threw = e;
      }
    });

    expect(threw).toBeNull(); // fail-open: caller still gets control
    expect(b._cacheValid()).toBeFalsy(); // cache NOT magically valid (falsey, may be null)
    const hits = calls.filter((c) => c.includes("CACHE_REFRESH"));
    expect(hits.length).toBe(1); // warn-once per process
    expect(hits[0]).toContain("code=CACHE_REFRESH");
  });

  it("G2: replay action failure warns and leaves the result contract intact", async () => {
    const b = new A11yBridge({ helperPath: "/fake/a11y-tree" });
    b.findElement = async () => ({ ref: "@e1" });
    b.click = async () => {
      throw new Error("click refused");
    };

    const { calls, result: out } = await withWarn(() =>
      b.replay([{ type: "focus_element", role: "AXButton", title: "Send" }]),
    );

    expect(out.ok).toBe(true); // unchanged: replay never fails the whole batch
    expect(out.total).toBe(1);
    expect(out.results[0].replayed).toBe(false);
    expect(out.results[0].error).toContain("click refused"); // detail still surfaced
    expect(calls.some((c) => c.includes("REPLAY_ACTION"))).toBe(true);
  });

  it("G3: trail never throws on a hostile error (exploding getters)", async () => {
    const b = staleBridge();
    const hostile = new Error("boom");
    Object.defineProperty(hostile, "name", {
      get() {
        throw new Error("getter exploded");
      },
    });
    Object.defineProperty(hostile, "code", {
      get() {
        throw new Error("getter exploded");
      },
    });
    b.snapshot = async () => {
      throw hostile;
    };

    let threw = null;
    await withWarn(async () => {
      try {
        await b._ensureFreshCache();
      } catch (e) {
        threw = e;
      }
    });
    expect(threw).toBeNull(); // a hostile error must never break the error path
  });

  it("G4: source pins — no bare empty catch remains, all four codes wired", () => {
    const src = fs.readFileSync(SRC, "utf8");
    // no re-silencing: an empty-bodied catch (with or without an ignored binding)
    expect(EMPTY_CATCH.test(src)).toBe(false);
    for (const code of ["SENSE_PREV_HANDLER", "REPLAY_ACTION", "CACHE_REFRESH", "HELPER_FS_PROBE"]) {
      expect(src).toContain(`a11yDegradedTrail("${code}"`);
    }
    // the trail must remain bounded + must never print err.message (path leak)
    expect(src).toContain("_A11Y_DEGRADED_MAX_CODES");
    const trailBody = src.slice(src.indexOf("function a11yDegradedTrail"), src.indexOf("class A11yBridge"));
    expect(trailBody.includes("err.message")).toBe(false);
    expect(trailBody.includes("_a11yDegradedCodes.has(code)")).toBe(true);
  });

  it("G5: helper names ending in Trail are the audited seam (guard against rename)", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).toContain("function a11yDegradedTrail(");
  });
});
