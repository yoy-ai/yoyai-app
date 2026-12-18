/**
 * Perception Governor — behaviour contract.
 *
 * Locks the rule that fixes the screenshot habit:
 *   - the source ladder is cheapest-first and `decide()` never returns
 *     "screenshot" unless the caller declared a genuine pixel need (or the
 *     surface exposes neither DOM nor a11y);
 *   - perception state is SHARED across browser and desktop lanes;
 *   - state expires on TTL and is dropped by invalidate();
 *   - telemetry counts every source so "how often do we screenshot?" becomes
 *     an answerable question.
 */

import { describe, it, expect, beforeEach } from "vitest";
import * as governorNS from "../../tools/perception-governor.js";

// Interop seam: the module is CommonJS, vitest may expose it as `.default`.
const governor = governorNS.default || governorNS;

describe("perception-governor — source ladder", () => {
  beforeEach(() => governor.reset());

  it("browser with DOM → dom (never pixels)", () => {
    const d = governor.decide({ surface: "browser", hasDom: true, hasA11y: true });
    expect(d.source).toBe("dom");
    expect(d.why).toMatch(/zero image tokens/);
  });

  it("desktop with a11y → a11y, and geometry stays on a11y", () => {
    const text = governor.decide({ surface: "desktop", hasA11y: true });
    expect(text.source).toBe("a11y");
    const geom = governor.decide({ surface: "desktop", hasA11y: true, needGeometry: true });
    expect(geom.source).toBe("a11y");
    expect(geom.why).toMatch(/never by eyeballed coordinates/);
  });

  it("only a declared pixel need may select screenshot", () => {
    const pixel = governor.decide({ surface: "desktop", hasA11y: true, needPixels: true });
    expect(pixel.source).toBe("screenshot");
    expect(pixel.why).toMatch(/genuine pixel need/);
  });

  it("a surface with neither DOM nor a11y can only fall back to screenshot", () => {
    const d = governor.decide({ surface: "desktop", hasDom: false, hasA11y: false });
    expect(d.source).toBe("screenshot");
    expect(d.why).toMatch(/neither DOM nor a11y/);
  });

  it("ladder is ordered cheapest-first", () => {
    expect(governor.LADDER).toEqual(["dom", "a11y", "vision", "screenshot"]);
  });

  it("an unknown surface still returns a usable answer, not a throw", () => {
    expect(() => governor.decide({ surface: "wat" })).not.toThrow();
    expect(governor.decide({ surface: "wat", hasA11y: true }).source).toBe("a11y");
  });
});

describe("perception-governor — shared state", () => {
  beforeEach(() => governor.reset());

  it("state recorded by one lane is readable by the other", () => {
    const r = governor.record({ surface: "browser", source: "dom", key: "shopfitter.com.au", elements: 42 });
    expect(r.stored).toBe(true);
    const hit = governor.read("browser", { key: "shopfitter.com.au" });
    expect(hit).toBeTruthy();
    expect(hit.elements).toBe(42);
    expect(hit.source).toBe("dom");
  });

  it("read() misses on an empty or wrong surface", () => {
    governor.record({ surface: "desktop", source: "a11y", key: "Finder" });
    expect(governor.read("browser", { key: "Finder" })).toBeNull();
    expect(governor.read("desktop", { key: "Finder" })).toBeTruthy();
  });

  it("entries expire after the TTL", async () => {
    governor.record({ surface: "desktop", source: "a11y", key: "Terminal" });
    expect(governor.read("desktop", { key: "Terminal", ttlMs: 1000 })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    expect(governor.read("desktop", { key: "Terminal", ttlMs: 10 })).toBeNull();
  });

  it("invalidate() drops every entry and reports the count", () => {
    governor.record({ surface: "browser", source: "dom" });
    governor.record({ surface: "desktop", source: "a11y" });
    const dropped = governor.invalidate("after click");
    expect(dropped).toBe(2);
    expect(governor.read("browser")).toBeNull();
    expect(governor.read("desktop")).toBeNull();
  });

  it("an unknown surface is refused rather than silently stored", () => {
    const r = governor.record({ surface: "wat", source: "dom" });
    expect(r.stored).toBe(false);
    expect(r.reason).toMatch(/unknown surface/);
  });
});

describe("perception-governor — telemetry", () => {
  beforeEach(() => governor.reset());

  it("counts every source and reports the pixel share", () => {
    governor.record({ surface: "browser", source: "dom" });
    governor.record({ surface: "browser", source: "dom" });
    governor.record({ surface: "desktop", source: "a11y" });
    governor.record({ surface: "desktop", source: "screenshot" });

    const s = governor.stats();
    expect(s.dom).toBe(2);
    expect(s.a11y).toBe(1);
    expect(s.screenshot).toBe(1);
    expect(s.total).toBe(4);
    // 1 pixel source out of 4 total = 25%
    expect(s.pixelShare).toBe(25);
  });

  it("pixelShare is 0 when nothing was captured — the whole point of the change", () => {
    governor.record({ surface: "browser", source: "dom" });
    governor.record({ surface: "desktop", source: "a11y" });
    const s = governor.stats();
    expect(s.pixelShare).toBe(0);
    expect(s.vision).toBe(0);
    expect(s.screenshot).toBe(0);
  });

  it("reset() clears state and counters (test seam)", () => {
    governor.record({ surface: "browser", source: "dom" });
    governor.reset();
    const s = governor.stats();
    expect(s.total).toBe(0);
    expect(s.cached).toBe(0);
  });
});
