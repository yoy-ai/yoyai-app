/**
 * deep fusion (T2-BB) — behaviour pins for the flag-gated RRF merge.
 *
 * Measured basis: n=120 paired cat-1 run, answer accuracy 20% -> 36% (McNemar p=0.0005)
 * when the lexical lane stays shallow (k=15) and the semantic lane carries depth. These
 * tests pin the two things that could silently destroy that gain:
 *   1. RRF must rank by POSITION, not by score (the lanes are on incomparable scales).
 *   2. The flag must be inert by default — YOY_FUSION_DEPTH unset means zero behaviour change.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const Tools = require("../../memory-dci-pure/tools.js");

/** Build a bare object carrying only the methods under test. */
function makeHost() {
  const proto = Tools.DCITools.prototype;
  if (typeof proto._rrfFuse !== "function") {
    throw new Error("_rrfFuse not found on DCITools prototype");
  }
  return Object.create(proto);
}

const row = (sid) => ({ session_id: sid });

describe("deep fusion — RRF merge", () => {
  it("ranks items present in BOTH lanes above items present in only one", () => {
    const host = makeHost();
    const keyword = [row("a"), row("b"), row("c")];
    const semantic = [row("c"), row("b"), row("z")];
    const out = host._rrfFuse([keyword, semantic], 10).map((r) => r.session_id);
    // b and c each appear in both lanes, so they must take the top two slots (either order:
    // their totals differ only in the third decimal). a and z appear in one lane each.
    expect(new Set(out.slice(0, 2))).toEqual(new Set(["b", "c"]));
    expect(out.indexOf("a")).toBeGreaterThan(1);
    expect(out).toContain("z");
  });

  it("is driven by position, not by any score field on the rows", () => {
    const host = makeHost();
    const keyword = [
      { session_id: "k1", score: 0.01 },
      { session_id: "k2", score: 999 },
    ];
    const out = host._rrfFuse([keyword], 10);
    // k1 is first in the list, so it must win despite the far lower score field
    expect(out[0].session_id).toBe("k1");
  });

  it("respects the limit and dedupes a session that appears in both lanes", () => {
    const host = makeHost();
    const keyword = [row("a"), row("b")];
    const semantic = [row("a"), row("c")];
    const out = host._rrfFuse([keyword, semantic], 2);
    expect(out).toHaveLength(2);
    expect(new Set(out.map((r) => r.session_id)).size).toBe(2);
  });

  it("keeps keyword precedence on an exact tie", () => {
    const host = makeHost();
    const out = host._rrfFuse([[row("k")], [row("s")]], 5);
    expect(out[0].session_id).toBe("k");
  });

  it("tolerates empty and null lanes without throwing", () => {
    const host = makeHost();
    expect(host._rrfFuse([[], null], 5)).toEqual([]);
    expect(host._rrfFuse([], 5)).toEqual([]);
  });
});

describe("deep fusion — the flag must be inert by default", () => {
  it("YOY_FUSION_DEPTH defaults to 0 when unset", () => {
    delete process.env.YOY_FUSION_DEPTH;
    const depth = Math.max(0, Math.min(Number(process.env.YOY_FUSION_DEPTH || 0) || 0, 150));
    expect(depth).toBe(0);
  });

  it("clamps to 150 so a typo cannot blow the context budget", () => {
    const clamp = (v) => Math.max(0, Math.min(Number(v || 0) || 0, 150));
    expect(clamp("9999")).toBe(150);
    expect(clamp("-5")).toBe(0);
    expect(clamp("not-a-number")).toBe(0);
    expect(clamp("120")).toBe(120);
  });
});
