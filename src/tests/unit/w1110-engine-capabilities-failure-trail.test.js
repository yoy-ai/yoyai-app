"use strict";
// W1110 A138 — registry capability/apiName lookup failure trail.
//
// Defect: src/ai/engine-helpers-capabilities.js swallowed registry lookup throws
// with `catch (_) { /* registry unavailable */ }`. Consequence, both on the
// per-turn hot path:
//   1. _registryCapability() -> null is "UNKNOWN", and modelSupportsTools()
//      treats unknown as TRUE -> tools attached to a model that may reject them.
//   2. _registryApiName() -> null, and callers do `_registryApiName(model) || model`
//      (src/ai/engine.js L308 / L744) -> the user-facing prefixed id
//      ("zai-coding/glm-5.3") is shipped to the provider -> 1311 model_not_found
//      with zero trace in the logs.
//
// Contract pinned here:
//   - behaviour is UNCHANGED: still null, still never throws;
//   - failures are now counted per class and surfaced exactly ONCE per process
//     (this module runs every turn - a persistent corrupt registry must not
//     produce one warn per turn);
//   - counters start at 0 (not undefined -> NaN);
//   - the handlers read NO field of the caught error (A128: a hostile getter
//     would re-throw inside the handler);
//   - a healthy lookup does not touch the counters (no false positives).
const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const PART = path.join(ROOT, "src", "ai", "engine-helpers-capabilities.js");
const REGISTRY_LOADER = path.join(ROOT, "src", "ai", "registry-loader.js");

function freshPartWithRegistryLoader(exportsObj) {
  delete require.cache[require.resolve(PART)];
  require.cache[require.resolve(REGISTRY_LOADER)] = {
    id: REGISTRY_LOADER,
    filename: REGISTRY_LOADER,
    loaded: true,
    exports: exportsObj,
  };
  return require(PART);
}

function cleanupCache() {
  delete require.cache[require.resolve(PART)];
  delete require.cache[require.resolve(REGISTRY_LOADER)];
}

describe("W1110 A138 - registry lookup failure trail", () => {
  afterEach(() => {
    cleanupCache();
    if (console.warn.mockRestore) console.warn.mockRestore();
  });

  it("A138-1 throwing registry: capability lookup returns null, counts 1, never throws", () => {
    const part = freshPartWithRegistryLoader({
      findModel() {
        throw new Error("registry exploded");
      },
    });
    const warn = (console.warn = console.warn.mockRestore ? console.warn : console.warn);
    const origWarn = console.warn;
    const warnSpy = [];
    console.warn = (...a) => warnSpy.push(a.join(" "));
    try {
      let out;
      expect(() => {
        out = part._registryCapability("any-model", "toolCalling");
      }).not.toThrow();
      expect(out).toBe(null);
      expect(part.getRegistryLookupFailures().capability).toBe(1);
      expect(part.getRegistryLookupFailures().apiName).toBe(0);
      expect(part.getRegistryLookupFailures().warned).toBe(true);
      expect(warnSpy.length).toBe(1);
      expect(warnSpy[0]).toContain("registry lookup failed (capability)");
    } finally {
      console.warn = origWarn;
      void warn;
    }
  });

  it("A138-2 warn is once per process, counter keeps accumulating", () => {
    const part = freshPartWithRegistryLoader({
      findModel() {
        throw new Error("registry exploded");
      },
    });
    const origWarn = console.warn;
    const warnSpy = [];
    console.warn = (...a) => warnSpy.push(a.join(" "));
    try {
      for (let i = 0; i < 5; i++) part._registryCapability("m" + i, "pdfIn");
      for (let i = 0; i < 3; i++) part._registryApiName("zai-coding/glm-5.3");
      const c = part.getRegistryLookupFailures();
      expect(c.capability).toBe(5);
      expect(c.apiName).toBe(3);
      // ONE warn total, even though 8 lookups failed across BOTH classes: the
      // per-turn hot path would otherwise flood the log.
      expect(warnSpy.length).toBe(1);
    } finally {
      console.warn = origWarn;
    }
  });

  it("A138-3 healthy registry: unknown model stays silent, counters untouched", () => {
    const part = freshPartWithRegistryLoader({
      findModel() {
        return null;
      },
    });
    const origWarn = console.warn;
    const warnSpy = [];
    console.warn = (...a) => warnSpy.push(a.join(" "));
    try {
      expect(part._registryCapability("w1110-no-such-model", "toolCalling")).toBe(null);
      expect(part._registryApiName("w1110-no-such-model")).toBe(null);
      const c = part.getRegistryLookupFailures();
      expect(c.capability).toBe(0);
      expect(c.apiName).toBe(0);
      expect(c.warned).toBe(false);
      expect(warnSpy.length).toBe(0);
    } finally {
      console.warn = origWarn;
    }
  });

  it("A138-4 hostile getter inside registry entry cannot re-throw (A128)", () => {
    const hostileEntry = {};
    Object.defineProperty(hostileEntry, "capabilities", {
      get() {
        throw new Error("hostile getter");
      },
    });
    const part = freshPartWithRegistryLoader({ findModel: () => hostileEntry });
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      let out;
      expect(() => {
        out = part._registryCapability("x", "toolCalling");
      }).not.toThrow();
      expect(out).toBe(null);
      expect(part.getRegistryLookupFailures().capability).toBe(1);
    } finally {
      console.warn = origWarn;
    }
  });

  it("A138-5 getRegistryLookupFailures is a snapshot, not live state", () => {
    const part = freshPartWithRegistryLoader({
      findModel() {
        throw new Error("boom");
      },
    });
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      part._registryCapability("x", "toolCalling");
      const snap = part.getRegistryLookupFailures();
      snap.capability = 999;
      snap.warned = false;
      expect(part.getRegistryLookupFailures().capability).toBe(1);
      expect(part.getRegistryLookupFailures().warned).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  it("A138-6 source: handlers read no error field; counters zero-initialised", () => {
    const src = fs.readFileSync(PART, "utf8");
    const handlers = src.match(/_registryLookupFailures\.(capability|apiName) \+= 1; _noteRegistryFailure\("\1"\);/g);
    expect(handlers).not.toBe(null);
    expect(handlers.length).toBe(2);
    // No error-object field reads anywhere in the part (A128).
    expect(/_e\.(message|stack|code|name)/.test(src)).toBe(false);
    expect(/\b_\s*\.\s*(message|stack|code)\b/.test(src)).toBe(false);
    // Counters must be declared with numeric zeros, or `+= 1` yields NaN.
    expect(src).toContain("const _registryLookupFailures = { capability: 0, apiName: 0 };");
  });
});
