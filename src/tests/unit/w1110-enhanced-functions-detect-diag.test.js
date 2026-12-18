/**
 * Pin test — src/renderer/js/enhanced-functions.js degradation diagnostics
 * (AME W1110 / A139, 16:15 tick)
 *
 * Before: two EMPTY catch sites sat on the Capabilities panel's status path:
 *   - efProvLabel(): a throwing SKILL_PROVIDERS getter fell through to the raw
 *     provider id — the registry could be broken with zero evidence.
 *   - efResolveCap(): when skDetectAuto threw (missing/!loaded capabilities-skills
 *     helper, config read failure) the catch swallowed it and returned
 *     `{ active: false }` — INDISTINGUISHABLE from "user has no key". A user with
 *     a perfectly good key saw "Needs an API key" and no log line existed.
 *
 * Fix is observability-only: per-process counters + one bounded warn per kind.
 * Both catches still fall back to the exact same values.
 *
 * Pins:
 *   1. ZERO empty catches remain in the file; both catch bodies carry the
 *      `intentional best-effort` sentinel and bump a counter.
 *   2. efProvLabel() still returns the fallback label when the registry throws.
 *   3. efResolveCap() still returns `{ active: false }` when skDetectAuto throws
 *      — but the capDetect counter now proves the "off" may be a failure.
 *   4. Happy path unchanged: real detection still yields active:true, no warn.
 *   5. Warn is once-per-kind-per-process while the counter keeps counting.
 *   6. Caught error objects are never read (hostile getters must not re-throw).
 *   7. getter returns a defensive copy.
 *   8. The manual-only rule (video gen stays off until a provider is picked) and
 *      the helper's throw-free-by-construction shape are both preserved.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const FILE = path.resolve(process.cwd(), "src/renderer/js/enhanced-functions.js");
const SRC = fs.readFileSync(FILE, "utf8");

/** Fresh sandbox per test => fresh module-scope counters. */
function load(overrides = {}) {
  const warn = vi.fn();
  const window = overrides.window || {};
  const document = { readyState: "loading", addEventListener: vi.fn() };
  const ctx = { window, document, console: { warn, error: vi.fn(), log: vi.fn() }, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: FILE });
  return { ctx, warn, window };
}

describe("A139 enhanced-functions degradation diagnostics", () => {
  it("A139-1 leaves zero empty catch sites and marks both as intentional", () => {
    const empties = SRC.match(/catch\s*(\([^)]*\))?\s*\{\s*(\/\*[\s\S]*?\*\/\s*)?\}/g) || [];
    // the only permitted brace-catch is the `_efBooted`-style guard-free file:
    // there must be none with an empty/comment-only body
    expect(empties).toEqual([]);
    expect(SRC).toContain('_efNoteDiagFailure("provLabel")');
    expect(SRC).toContain('_efNoteDiagFailure("capDetect")');
    const helper = SRC.slice(SRC.indexOf("function _efNoteDiagFailure"));
    expect(helper.slice(0, helper.indexOf("\n}"))).not.toContain("catch");
  });

  it("A139-2 efProvLabel falls back when the provider registry throws", () => {
    const window = {};
    Object.defineProperty(window, "SKILL_PROVIDERS", {
      get() {
        throw new Error("registry exploded");
      },
      configurable: true,
    });
    const { ctx } = load({ window });
    expect(ctx.efProvLabel("vision", "openai")).toBe("OpenAI");
    expect(ctx.efProvLabel("vision", "unknown-provider-x")).toBe("unknown-provider-x");
    expect(ctx.window.efGetDiagFailureCounters().provLabel).toBe(2);
  });

  it("A139-3 efResolveCap still reports off when skDetectAuto throws — but counted", () => {
    const window = {
      skDetectAuto: () => {
        throw new Error("helper not loaded");
      },
    };
    const { ctx, warn } = load({ window });
    const out = ctx.efResolveCap("vision", { skills: {} }, {});
    return out.then((r) => {
      expect(r).toEqual({ active: false });
      expect(ctx.window.efGetDiagFailureCounters().capDetect).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("[enhanced-functions] capDetect");
    });
  });

  it("A139-4 happy path is byte-for-byte unchanged (active true, no warn)", async () => {
    const window = { skDetectAuto: async () => ({ provider: "openai", key: "sk-test" }) };
    const { ctx, warn } = load({ window });
    const r = await ctx.efResolveCap("vision", { skills: {} }, {});
    expect(r).toEqual({ active: true, provider: "openai", model: null, manual: false, hasKey: "sk-test" });
    expect(warn).not.toHaveBeenCalled();
    expect(ctx.window.efGetDiagFailureCounters()).toEqual({ provLabel: 0, capDetect: 0 });
  });

  it("A139-5 warns once per kind but keeps counting", async () => {
    const window = {
      skDetectAuto: () => {
        throw new Error("boom");
      },
    };
    const { ctx, warn } = load({ window });
    for (let i = 0; i < 3; i += 1) await ctx.efResolveCap("vision", { skills: {} }, {});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(ctx.window.efGetDiagFailureCounters().capDetect).toBe(3);
  });

  it("A139-6 never touches the caught error object (hostile getters)", async () => {
    const hostile = {};
    for (const prop of ["message", "stack", "name", "code", "toString"]) {
      Object.defineProperty(hostile, prop, {
        get() {
          throw new Error("hostile getter " + prop);
        },
      });
    }
    const windowA = {};
    Object.defineProperty(windowA, "SKILL_PROVIDERS", {
      get() {
        throw hostile;
      },
      configurable: true,
    });
    const { ctx } = load({ window: windowA });
    expect(() => ctx.efProvLabel("vision", "openai")).not.toThrow();
    expect(ctx.efProvLabel("vision", "openai")).toBe("OpenAI");

    const windowB = {
      skDetectAuto: () => {
        throw hostile;
      },
    };
    const { ctx: ctxB } = load({ window: windowB });
    await expect(ctxB.efResolveCap("vision", { skills: {} }, {})).resolves.toEqual({ active: false });
  });

  it("A139-7 getter returns a defensive copy", async () => {
    const window = {
      skDetectAuto: () => {
        throw new Error("boom");
      },
    };
    const { ctx } = load({ window });
    await ctx.efResolveCap("vision", { skills: {} }, {});
    const first = ctx.window.efGetDiagFailureCounters();
    first.capDetect = 999;
    first.provLabel = 999;
    expect(ctx.window.efGetDiagFailureCounters()).toEqual({ provLabel: 0, capDetect: 1 });
  });

  it("A139-8 manual-only rule preserved and detect is never consulted", async () => {
    expect(SRC).toContain("if (EF_MANUAL_CAPS.has(cap)) return { active: false };");
    const skDetectAuto = vi.fn(async () => ({ provider: "openai", key: "k" }));
    const { ctx } = load({ window: { skDetectAuto } });
    expect(await ctx.efResolveCap("videogen", { skills: {} }, {})).toEqual({ active: false });
    expect(skDetectAuto).not.toHaveBeenCalled();
  });
});
