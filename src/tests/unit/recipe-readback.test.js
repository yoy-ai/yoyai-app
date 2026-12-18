/**
 * recipe-readback — W5 tests
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A verified success must make the NEXT run of the same task start higher
 *   up the ladder (cheaper), but only after repeated wins — one lucky success
 *   must never permanently skip cheaper rungs, and stale entries must expire.
 */
const { describe, it, expect } = global;

const { createRecipeReadback, fingerprintRequest, DEFAULTS } = require("../../runtime/automation/recipe-readback.js");
const { AutomationOrchestrator } = require("../../runtime/automation/orchestrator.js");

function makeReadback({ saved, clock = 1_000_000 } = {}) {
  const store = { value: undefined };
  const rb = createRecipeReadback({
    load: async () => saved || {},
    save: async (e) => {
      store.value = e;
    },
    now: () => clock,
  });
  return { rb, getSaved: () => store.value, setClock: (t) => (clock = t) };
}

describe("fingerprintRequest", () => {
  it("is stable across whitespace/case variations", () => {
    const a = fingerprintRequest({ action: "Click", target: "  Save   Button " });
    const b = fingerprintRequest({ action: "click", target: "save button" });
    expect(a).toBe(b);
  });

  it("uses object target label/name, falls back to app", () => {
    expect(fingerprintRequest({ action: "click", target: { label: "OK" } })).toBe(
      fingerprintRequest({ action: "click", target: "ok" }),
    );
    expect(fingerprintRequest({ action: "open", app: "Blender" })).toBe("open:blender");
  });

  it("caps runaway targets and tolerates garbage", () => {
    const fp = fingerprintRequest({ action: "x", target: "y".repeat(500) });
    expect(fp.length).toBeLessThan(140);
    expect(() => fingerprintRequest(null)).not.toThrow();
    expect(() => fingerprintRequest(undefined)).not.toThrow();
    expect(fingerprintRequest({})).toBe("unknown:");
  });
});

describe("recipe-readback record/suggest", () => {
  it("returns null until PROMOTE_AFTER wins, then the rung", async () => {
    const { rb } = makeReadback();
    const req = { action: "click", target: "Save" };
    expect(await rb.suggest(req)).toBeNull(); // nothing recorded

    await rb.record({ rung: { key: "a11y" }, request: req });
    expect(await rb.suggest(req)).toBeNull(); // 1 win — not enough

    await rb.record({ rung: { key: "a11y" }, request: req });
    expect(await rb.suggest(req)).toBe("a11y"); // 2 wins — promoted
  });

  it("a changed rung restarts the win count", async () => {
    const { rb } = makeReadback();
    const req = { action: "click", target: "Save" };
    await rb.record({ rung: { key: "a11y" }, request: req });
    await rb.record({ rung: { key: "vision" }, request: req }); // rung changed
    expect(await rb.suggest(req)).toBeNull(); // back to 1 win
    await rb.record({ rung: { key: "vision" }, request: req });
    expect(await rb.suggest(req)).toBe("vision");
  });

  it("entries expire after TTL", async () => {
    const { rb, setClock } = makeReadback({ clock: 1_000_000 });
    const req = { action: "click", target: "Save" };
    await rb.record({ rung: { key: "a11y" }, request: req });
    await rb.record({ rung: { key: "a11y" }, request: req });
    expect(await rb.suggest(req)).toBe("a11y");

    setClock(1_000_000 + DEFAULTS.TTL_MS + 1);
    expect(await rb.suggest(req)).toBeNull(); // expired
  });

  it("persistence round-trips: saved entries reload on next instance", async () => {
    let disk = {};
    const rb1 = createRecipeReadback({
      load: async () => disk,
      save: async (e) => {
        disk = e;
      },
      now: () => 5_000_000,
    });
    const req = { action: "type", target: "search box" };
    await rb1.record({ rung: { key: "browser" }, request: req });
    await rb1.record({ rung: { key: "browser" }, request: req });

    const rb2 = createRecipeReadback({
      load: async () => disk,
      save: async () => {},
      now: () => 5_000_001,
    });
    expect(await rb2.suggest(req)).toBe("browser");
  });

  it("a corrupt store is treated as empty, never fatal", async () => {
    const rb = createRecipeReadback({
      load: async () => {
        throw new Error("disk on fire");
      },
      save: async () => {
        throw new Error("still on fire");
      },
    });
    await expect(rb.record({ rung: { key: "cli" }, request: { action: "a" } })).resolves.toBe(false);
    await expect(rb.suggest({ action: "a" })).resolves.toBeNull();
  });

  it("record without a rung key is a no-op", async () => {
    const { rb } = makeReadback();
    expect(await rb.record({ request: {} })).toBe(false);
    expect(await rb.record({})).toBe(false);
    expect(await rb.record(null)).toBe(false);
  });

  it("LRU eviction keeps the store capped", async () => {
    const { rb } = makeReadback();
    const cfg = { ...DEFAULTS, MAX_ENTRIES: 3, PROMOTE_AFTER: 1 };
    const rbSmall = createRecipeReadback({ config: cfg });
    for (let i = 0; i < 5; i++) {
      await rbSmall.record({ rung: { key: "cli" }, request: { action: `a${i}` } });
    }
    // cannot inspect internals directly — use entryFor
    expect(await rbSmall.entryFor({ action: "a0" })).toBeNull(); // oldest evicted
    expect(await rbSmall.entryFor({ action: "a4" })).not.toBeNull();
  });

  it("forget() removes a stale suggestion", async () => {
    const { rb } = makeReadback();
    const req = { action: "click", target: "Save" };
    await rb.record({ rung: { key: "a11y" }, request: req });
    await rb.record({ rung: { key: "a11y" }, request: req });
    expect(await rb.suggest(req)).toBe("a11y");
    await rb.forget(req);
    expect(await rb.suggest(req)).toBeNull();
  });
});

describe("W5 integration: orchestrator learn rung + read-back", () => {
  it("a verified success records; repeat task suggests the winning rung", async () => {
    const { rb } = makeReadback();
    const orch = new AutomationOrchestrator();
    // canonical W5 wiring: the learn rung handler persists the win
    orch.register("learn", async ({ rung, request }) => {
      await rb.record({ rung, request });
    });
    orch.register("cli", async (req) => ({ success: true, output: `did ${req.action}` }));

    const req = { action: "export", target: "png" };
    const r1 = await orch.execute(req);
    expect(r1.success).toBe(true);
    expect(await rb.suggest(req)).toBeNull(); // 1 win

    await orch.execute(req); // win 2
    expect(await rb.suggest(req)).toBe("cli"); // start here next time
  });
});
