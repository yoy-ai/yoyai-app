/**
 * W6 tests — automation-executor wiring into tool-executor dispatch.
 *
 * Verifies:
 *  1. createAutomationExecutor builds a ladder that delegates to the
 *     executor's own primitives (a11y / vision).
 *  2. A11y success short-circuits (cheapest rung wins).
 *  3. A11y failure promotes to vision (a11y_find coords + mouse_click).
 *  4. Ladder failure returns ok:false (never throws).
 *  5. Recipe suggestion seeds skipRungs (start at the proven rung).
 *  6. Missing prerequisites (no _takeScreenshot) -> null (caller falls back).
 *  7. Full chain: two successes -> record -> suggest -> skip cheaper rungs.
 *  8. Persistence: recipes round-trip through the injected store.
 *  9. Direct-path guarantee: a throwing ladder never blocks the fallback.
 */

"use strict";

const assert = require("assert");
const { createAutomationExecutor } = require("../../../src/runtime/automation/automation-executor.js");

// ── Test harness: minimal ToolExecutor stand-in with injectable primitives ──
function makeExecutor(overrides = {}) {
  const calls = [];
  const executor = {
    calls,
    _logger: { debug: (...a) => calls.push(["log", ...a]) },
    _actionVerifier: null,
    _takeScreenshot: async () => ({ success: true, path: "/tmp/s.png" }),
    _a11yClick: async (args) => {
      calls.push(["a11yClick", args.description]);
      if (overrides.a11yClick) return overrides.a11yClick(args);
      return { success: true, method: "a11y-native" };
    },
    _a11yFind: async (args) => {
      calls.push(["a11yFind", args.description]);
      if (overrides.a11yFind) return overrides.a11yFind(args);
      return { success: true, x: 120, y: 240 };
    },
    _mouseClick: async (x, y) => {
      calls.push(["mouseClick", x, y]);
      if (overrides.mouseClick) return overrides.mouseClick(x, y);
      return { success: true };
    },
  };
  return executor;
}

describe("W6 automation-executor: wiring", () => {
  it("builds a ladder with a11y + vision rungs from live primitives", () => {
    const ex = makeExecutor();
    const ae = createAutomationExecutor(ex);
    assert.ok(ae, "executor wiring should build");
    assert.ok(ae.orchestrator, "orchestrator present");
    assert.ok(typeof ae.execute === "function", "execute() exposed");
    const keys = ae.orchestrator.ladder.map((r) => r.key);
    assert.ok(keys.includes("a11y"), "a11y rung registered");
    assert.ok(keys.includes("vision"), "vision rung registered");
  });

  it("returns null when prerequisites are missing (safe fallback)", () => {
    const broken = { _a11yClick: async () => ({ success: true }) }; // no _takeScreenshot
    assert.strictEqual(createAutomationExecutor(broken), null);
    assert.strictEqual(createAutomationExecutor(null), null);
  });

  it("a11y success short-circuits — cheapest rung wins", async () => {
    const ex = makeExecutor();
    const ae = createAutomationExecutor(ex);
    const res = await ae.execute({ action: "click", target: "Save button" });
    assert.strictEqual(res.success, true, JSON.stringify(res));
    assert.strictEqual(res.rung && res.rung.key, "a11y");
    assert.deepStrictEqual(ex.calls.filter((c) => c[0] === "a11yClick").length, 1, "exactly one a11yClick attempt");
    assert.strictEqual(ex.calls.filter((c) => c[0] === "mouseClick").length, 0, "vision rung never reached");
  });

  it("a11y failure promotes to vision (find coords + mouse click)", async () => {
    const ex = makeExecutor({
      a11yClick: async () => ({ success: false, error: "not found" }),
    });
    const ae = createAutomationExecutor(ex);
    const res = await ae.execute({ action: "click", target: "Cancel" });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.rung && res.rung.key, "vision");
    const clicks = ex.calls.filter((c) => c[0] === "mouseClick");
    assert.strictEqual(clicks.length, 1);
    assert.deepStrictEqual(clicks[0].slice(1), [120, 240], "clicked the found coords");
  });

  it("ladder failure returns ok:false — never throws (G9)", async () => {
    const ex = makeExecutor({
      a11yClick: async () => ({ success: false, error: "a11y down" }),
      a11yFind: async () => ({ success: false, error: "find down" }),
    });
    const ae = createAutomationExecutor(ex);
    const res = await ae.execute({ action: "click", target: "Anything" });
    assert.strictEqual(res.success, false);
  });

  it("recipe suggestion seeds skipRungs — proven rung starts the ladder", async () => {
    const ex = makeExecutor();
    const ae = createAutomationExecutor(ex);

    // T-022: spy on the options handed to the ladder so the seeding claim is
    // actually verified. Before this, the case built createRecipeReadback
    // (`shared`) and never used it, and its only wiring assertion was
    // typeof ae.recipes.suggest === "function" -- the skip-cheaper-rungs
    // behaviour was never exercised.
    const realLadderExecute = ae.orchestrator.execute.bind(ae.orchestrator);
    const seededOptions = [];
    ae.orchestrator.execute = async (request, options) => {
      seededOptions.push(options && options.skipRungs);
      return realLadderExecute(request, options);
    };

    // Run 1: no recipe yet -> no seeding; the ladder walks from the bottom.
    await ae.execute({ action: "click", target: "Save button" });
    assert.strictEqual(seededOptions[0], undefined, "no recipe -> no skipRungs seeding");

    // Two consecutive a11y successes -> recipe promoted
    await ae.execute({ action: "click", target: "Save button" });
    const suggested = await ae.recipes.suggest({ action: "click", target: "Save button" });
    assert.strictEqual(suggested, "a11y", "recipe promoted after 2 wins");

    // Run 3: the promoted recipe must seed skipRungs with every rung cheaper
    // than the proven one, so the ladder starts DIRECTLY at the a11y rung.
    ex.calls.length = 0;
    const seededRun = await ae.execute({ action: "click", target: "Save button" });
    assert.deepStrictEqual(
      seededOptions[2],
      ["builtin", "app-harness", "cli", "browser"],
      "cheaper rungs than a11y are skipped",
    );
    assert.strictEqual(seededRun.rung && seededRun.rung.key, "a11y", "starts at the proven rung");
    assert.strictEqual(ex.calls.filter((c) => c[0] === "a11yClick").length, 1, "a11y rung entered directly");
    assert.strictEqual(ex.calls.filter((c) => c[0] === "mouseClick").length, 0, "vision rung never reached");
    assert.strictEqual(ex.calls.filter((c) => c[0] === "a11yFind").length, 0, "vision locate never attempted");
    // Persistence round-trip through an injected store is covered by the next
    // test; here we assert the wiring surfaces recipes.suggest for callers.
    assert.strictEqual(typeof ae.recipes.suggest, "function");
  });

  it("persistence: injected store round-trips promoted recipes", async () => {
    const store = { entries: null };
    const save = async (entries) => {
      store.entries = entries;
    };
    const load = async () => store.entries || {};
    const { createRecipeReadback } = require("../../../src/runtime/automation/recipe-readback.js");
    const r1 = createRecipeReadback({ load, save });
    const _req = { action: "click", target: "Save" };
    await r1.record({ rung: { key: "a11y" }, request: _req });
    await r1.record({ rung: { key: "a11y" }, request: _req });
    const r2 = createRecipeReadback({ load, save }); // fresh instance reads store
    const s = await r2.suggest({ action: "click", target: "Save" });
    assert.strictEqual(s, "a11y", "promoted recipe survives instance rebuild");
  });

  it("execute() tolerates a throwing orchestrator (advisory-only invariant)", async () => {
    const ex = makeExecutor();
    const ae = createAutomationExecutor(ex);
    // Sabotage the orchestrator
    ae.orchestrator.execute = async () => {
      throw new Error("ladder exploded");
    };
    let caught = null;
    try {
      await ae.execute({ action: "click", target: "X" });
    } catch (e) {
      caught = e;
    }
    // The wiring layer must surface the failure as a result, not an exception,
    // so the dispatch-level fallback path stays reachable.
    assert.ok(caught === null || caught === undefined, "must not throw past execute()");
  });
});
