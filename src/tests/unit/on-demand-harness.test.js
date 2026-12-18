/**
 * on-demand harness generation — W4 tests
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A missing app harness must be recoverable AT RUNTIME — never "restart
 *   YOY and try again". Probing costs subprocesses, so confirmed-misses are
 *   cached per session, but build failures are never cached (transient).
 */
const { describe, it, expect } = global;

const { createOnDemandGenerator } = require("../../app-control/on-demand.js");

function makeDeps({ exists = async () => null, build = async () => null } = {}) {
  const harnesses = new Map();
  const discovered = new Map();
  const methods = new Map();
  const gen = createOnDemandGenerator({
    appExists: exists,
    buildExecutor: build,
    harnesses,
    discovered,
    methods,
  });
  return { gen, harnesses, discovered, methods };
}

describe("on-demand generation", () => {
  it("builds and registers a harness for an installed app", async () => {
    const executor = async () => ({ success: true });
    const { gen, harnesses, discovered } = makeDeps({
      exists: async () => "/Applications/Blender.app",
      build: async () => executor,
    });
    const name = await gen.generate("Blender");
    expect(name).toBe("Blender");
    expect(harnesses.get("Blender")).toBe(executor);
    // discovered registered BEFORE build (builder reads appPath from it)
    expect(discovered.get("Blender").appPath).toBe("/Applications/Blender.app");
    expect(discovered.get("Blender").method).toBe("on-demand");
  });

  it("is idempotent — already-registered names short-circuit", async () => {
    let probed = 0;
    const { gen } = makeDeps({
      exists: async () => {
        probed++;
        return "/x";
      },
      build: async () => async () => ({}),
    });
    await gen.generate("Safari");
    const again = await gen.generate("Safari");
    expect(again).toBe("Safari");
    expect(probed).toBe(1);
  });

  it("negative-caches confirmed-miss names for the session", async () => {
    let probed = 0;
    const { gen } = makeDeps({
      exists: async () => {
        probed++;
        return null;
      },
    });
    expect(await gen.generate("NotInstalled")).toBeNull();
    expect(await gen.generate("NotInstalled")).toBeNull();
    expect(probed).toBe(1); // second call served from cache
    expect(gen.cachedMisses()).toContain("notinstalled");
    gen.resetCache();
    expect(gen.cachedMisses()).toEqual([]);
    expect(await gen.generate("NotInstalled")).toBeNull();
    expect(probed).toBe(2); // cache cleared -> re-probe
  });

  it("case-insensitive negative cache", async () => {
    let probed = 0;
    const { gen } = makeDeps({
      exists: async () => {
        probed++;
        return null;
      },
    });
    await gen.generate("Blender");
    await gen.generate("blender");
    expect(probed).toBe(1);
  });

  it("build failure is NOT cached — retry may succeed", async () => {
    let attempts = 0;
    const { gen, harnesses } = makeDeps({
      exists: async () => "/Applications/X.app",
      build: async () => {
        attempts++;
        return attempts === 1 ? null : async () => ({ success: true }); // fail then succeed
      },
    });
    expect(await gen.generate("X")).toBeNull();
    expect(harnesses.has("X")).toBe(false);
    expect(await gen.generate("X")).toBe("X"); // second attempt builds
    expect(harnesses.has("X")).toBe(true);
  });

  it("probe throw = not evidence of absence — not cached", async () => {
    let probed = 0;
    const { gen } = makeDeps({
      exists: async () => {
        probed++;
        throw new Error("timeout");
      },
    });
    expect(await gen.generate("Y")).toBeNull();
    expect(gen.cachedMisses()).toEqual([]); // NOT cached
    expect(await gen.generate("Y")).toBeNull();
    expect(probed).toBe(2); // retried — probe failure ≠ absent
  });

  it("build throw is swallowed (treated as build failure, not cached)", async () => {
    const { gen } = makeDeps({
      exists: async () => "/Applications/Z.app",
      build: async () => {
        throw new Error("builder exploded");
      },
    });
    await expect(gen.generate("Z")).resolves.toBeNull();
  });

  it("empty/garbage names return null without probing", async () => {
    let probed = 0;
    const { gen } = makeDeps({
      exists: async () => {
        probed++;
        return "/x";
      },
    });
    expect(await gen.generate("")).toBeNull();
    expect(await gen.generate(null)).toBeNull();
    expect(await gen.generate(undefined)).toBeNull();
    expect(await gen.generate("   ")).toBeNull();
    expect(probed).toBe(0);
  });

  it("non-string appPath (boolean true) is tolerated", async () => {
    const { gen, discovered } = makeDeps({
      exists: async () => true, // open -Ra found it, no path
      build: async () => async () => ({}),
    });
    expect(await gen.generate("Found")).toBe("Found");
    expect(discovered.get("Found").appPath).toBeNull();
  });

  it("existing discovered entry is never overwritten", async () => {
    const { gen, discovered } = makeDeps({
      exists: async () => "/Applications/W.app",
      build: async () => async () => ({}),
    });
    discovered.set("W", { appPath: "/custom/path.app", method: "cli" });
    await gen.generate("W");
    expect(discovered.get("W").method).toBe("cli"); // preserved
  });
});
