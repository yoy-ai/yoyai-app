/**
 * ladder-bridge tests — W7 (2026-09-25)
 *
 * Regression lock for "use_app actions bypass the automation ladder":
 * W1-W6 built the escalation ladder but W6 only wired it into the a11y_click
 * TOOL. use_app — the primary app-control entry — dispatched straight to the
 * app executor, so app clicks got no verification, no failure-pattern
 * ingestion, and no recipe read-back.
 *
 * Two layers locked here:
 *   1. bridge invariants (advisory-only: never throws, never blocks)
 *   2. wiring anchors (the bridge is actually published + consulted)
 *
 * Style: Node assert + vitest globals (describe/it) — matches existing tests.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const { setLadder, getLadder, clearLadder, routeThroughLadder } = require("../../app-control/ladder-bridge.js");

const REPO = path.resolve(__dirname, "../../..");

describe("ladder-bridge", () => {
  afterEach(() => clearLadder());

  describe("published ladder lifecycle", () => {
    it("starts with no ladder", () => {
      clearLadder();
      assert.strictEqual(getLadder(), null);
    });

    it("publishes a ladder that has execute()", () => {
      const l = { execute: async () => ({ success: true }) };
      assert.strictEqual(setLadder(l), l);
      assert.strictEqual(getLadder(), l);
    });

    it("rejects objects without execute()", () => {
      assert.strictEqual(setLadder({}), null);
      assert.strictEqual(getLadder(), null);
      assert.strictEqual(setLadder(null), null);
      assert.strictEqual(setLadder(undefined), null);
      assert.strictEqual(setLadder("nope"), null);
    });

    it("clearLadder removes the ladder", () => {
      setLadder({ execute: async () => ({ success: true }) });
      clearLadder();
      assert.strictEqual(getLadder(), null);
    });
  });

  describe("ADVISORY invariant — never blocks the direct path", () => {
    it("returns null when no ladder is published (zero behaviour change)", async () => {
      clearLadder();
      assert.strictEqual(await routeThroughLadder({ action: "click", target: "Save" }), null);
    });

    it("returns the result on ladder success", async () => {
      const res = { success: true, rung: { key: "a11y" }, output: "clicked" };
      setLadder({ execute: async () => res });
      assert.strictEqual(await routeThroughLadder({ action: "click", target: "Save" }), res);
    });

    it("returns null (not an error) when the ladder reports failure", async () => {
      setLadder({ execute: async () => ({ success: false, error: "no rung available" }) });
      assert.strictEqual(await routeThroughLadder({ action: "click", target: "Save" }), null);
    });

    it("returns null when the ladder throws", async () => {
      setLadder({
        execute: async () => {
          throw new Error("ladder exploded");
        },
      });
      assert.strictEqual(await routeThroughLadder({ action: "click", target: "Save" }), null);
    });

    it("returns null for a malformed request instead of throwing", async () => {
      setLadder({ execute: async () => ({ success: true }) });
      assert.strictEqual(await routeThroughLadder(null), null);
      assert.strictEqual(await routeThroughLadder(undefined), null);
      assert.strictEqual(await routeThroughLadder("nope"), null);
    });

    it("passes the request through unchanged", async () => {
      let seen = null;
      setLadder({
        execute: async (r) => {
          seen = r;
          return { success: true };
        },
      });
      const req = { action: "click", target: "Export PDF", app: "Preview" };
      await routeThroughLadder(req);
      assert.deepStrictEqual(seen, req);
    });
  });

  describe("wiring anchors — the bridge must actually be used", () => {
    it("tool-executor publishes its ladder to the bridge", () => {
      // [2026-11-07 retarget] the setLadder wiring was carved verbatim into the ctor
      // family file during the tool-executor split — read parent+child so the guard
      // survives either layout (r02 concat precedent).
      const src =
        fs.readFileSync(path.join(REPO, "src/tool-executor.js"), "utf8") +
        fs.readFileSync(path.join(REPO, "src/tool-executor-ctor-family.js"), "utf8");
      assert.ok(
        // [u647 longfn split 2026-11-20] pin re-pointed same-PR: the setLadder call
        // moved verbatim into _initExecutorAutomation(self) — this→self only wording.
        src.includes('require("./app-control/ladder-bridge").setLadder(self._automationExecutor)'),
        "tool-executor must publish _automationExecutor to the bridge",
      );
    });

    it("app-control consults the bridge before the direct executor", () => {
      const src = fs.readFileSync(path.join(REPO, "src/app-control/index.js"), "utf8");
      assert.ok(src.includes("routeThroughLadder"), "app-control must call routeThroughLadder");
      const bridgeCall = src.indexOf('routeThroughLadder({ action: "click"');
      const directCall = src.indexOf("const result = await executor({ action: actionNorm, ...params });");
      assert.ok(bridgeCall > -1, "ladder-first click routing must exist");
      assert.ok(directCall > -1, "direct executor call must still exist (fallback)");
      assert.ok(bridgeCall < directCall, "ladder must be consulted BEFORE the direct executor");
    });

    it("the ladder-first block is wrapped in try/catch (advisory only)", () => {
      const src = fs.readFileSync(path.join(REPO, "src/app-control/index.js"), "utf8");
      const idx = src.indexOf('routeThroughLadder({ action: "click"');
      assert.ok(idx > -1);
      const before = src.slice(Math.max(0, idx - 600), idx);
      assert.ok(before.includes("try {"), "ladder call must sit inside a try block");
    });
  });
});
