/**
 * perception-governor-wiring.test.js — proves the governor is actually WIRED,
 * not merely present.
 *
 * The defect this guards against: perception-governor.js had 14 passing unit
 * tests while zero production files imported it. Unit tests proved the registry
 * worked; nothing proved anything ever called it. These tests assert the wiring
 * itself, from the outside, using only public behaviour:
 *
 *   1. an a11y perceive publishes an entry another router instance can read
 *      (cross-lane reuse = the whole point of a module-level registry)
 *   2. the reusing instance does NOT snapshot again (no second capture cost)
 *   3. invalidateCache() drops the shared entry, so the next reader pays fresh
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";

// Both modules must resolve to the SAME CommonJS instance. Under vitest an ESM
// `import * as governor` wraps CJS in a namespace copy, so governor.reset() would
// clear a different registry than the one the router wrote to — the test would
// fail while production was correct. createRequire keeps one shared instance,
// which is exactly what the module-level registry is designed around.
const require = createRequire(import.meta.url);
const governor = require("../../tools/perception-governor.js");
const { PerceptionRouter } = require("../../tools/perception-router.js");

const TREE = {
  role: "AXWindow",
  label: "Test Window",
  children: [
    { role: "AXButton", label: "Save", ref: "e1", position: [10, 20], size: [80, 30] },
    { role: "AXTextField", label: "Email", ref: "e2", position: [10, 80], size: [200, 30] },
  ],
};

function fakeBridge(counter) {
  return {
    isAvailable: async () => true,
    snapshot: async () => {
      counter.n += 1;
      return TREE;
    },
    findElement: async () => null,
  };
}

function makeRouter(counter) {
  return new PerceptionRouter({
    a11yBridge: fakeBridge(counter),
    logger: { warn() {}, debug() {}, error() {} },
  });
}

describe("perception-governor wiring — router → registry", () => {
  beforeEach(() => governor.reset());

  it("an a11y perceive publishes a shared entry", async () => {
    const counter = { n: 0 };
    const router = makeRouter(counter);

    const first = await router.perceive({});
    expect(first.source).toBe("a11y");
    expect(counter.n).toBe(1);

    const shared = governor.read("desktop", { key: "*", ttlMs: 5000 });
    expect(shared).toBeTruthy();
    expect(shared.source).toBe("a11y");
    expect(shared.payload).toBeTruthy();
    expect(shared.payload.elementCount).toBeGreaterThan(0);
  });

  it("a SECOND router instance reuses the entry without snapshotting again", async () => {
    const counter = { n: 0 };

    // Lane A perceives.
    await makeRouter(counter).perceive({});
    expect(counter.n).toBe(1);

    // Lane B is a fresh instance — its local cache is empty, so if it answers
    // at all, it answered from the SHARED registry. That is cross-lane reuse.
    const laneB = await makeRouter(counter).perceive({});
    expect(laneB.shared).toBe(true);
    expect(counter.n).toBe(1); // no second capture
  });

  it("invalidateCache() drops the shared entry so the next read is fresh", async () => {
    const counter = { n: 0 };
    const router = makeRouter(counter);

    await router.perceive({});
    expect(governor.read("desktop", { key: "*" })).toBeTruthy();

    router.invalidateCache();
    expect(governor.read("desktop", { key: "*" })).toBeNull();

    await router.perceive({});
    expect(counter.n).toBe(2); // genuinely re-derived
  });

  it("the screenshot path records a pixel read in telemetry", async () => {
    // No a11y, no vision → the ladder's last resort. It must still be counted.
    const router = new PerceptionRouter({
      takeScreenshot: async () => null,
      logger: { warn() {}, debug() {}, error() {} },
    });
    await router.perceive({});
    const s = governor.stats();
    expect(s.screenshot).toBeGreaterThanOrEqual(1);
  });
});

/**
 * ENFORCEMENT WIRING — added 2026-11-09b.
 *
 * The defect this guards against is the same one as above, one layer deeper:
 * `decide()` had passing unit tests and ZERO production callers, so the ladder
 * was a documented opinion rather than a policy. preflight() gives it a real
 * caller at the dispatch choke point, and these tests pin BOTH halves:
 *   · behaviour — a redundant capture is refused, a declared pixel need passes
 *   · wiring   — tool-executor.js actually calls it (catches the silent unwind)
 */
import fs from "node:fs";
import path from "node:path";

describe("perception-governor enforcement — dispatch choke point", () => {
  beforeEach(() => governor.reset());

  function seedA11y(app) {
    governor.record({
      surface: "desktop",
      source: "a11y",
      key: app || "*",
      elements: 2,
      payload: { ok: true, elements: [{ role: "AXButton", label: "Save", ref: "e1" }] },
    });
  }

  it("refuses a redundant capture when fresh structured state exists", () => {
    seedA11y();
    const gate = governor.preflight({ toolName: "take_screenshot", args: {} });
    expect(gate.blocked).toBe(true);
    expect(gate.escape).toMatch(/needPixels/);
    expect(gate.entry.payload.elements.length).toBe(1);
    expect(governor.stats().avoided).toBe(1);
  });

  it("allows the capture when the caller declares a genuine pixel need", () => {
    seedA11y();
    const gate = governor.preflight({ toolName: "take_screenshot", args: { needPixels: true } });
    expect(gate.blocked).toBe(false);
    expect(gate.decision.source).toBe("screenshot");
  });

  it("allows the capture when nothing fresh is known", () => {
    const gate = governor.preflight({ toolName: "take_screenshot", args: {} });
    expect(gate.blocked).toBe(false);
  });

  it("never reuses a stale entry — a state-changing action must re-derive", () => {
    seedA11y();
    governor.invalidate("mouse_click");
    const gate = governor.preflight({ toolName: "take_screenshot", args: {} });
    expect(gate.blocked).toBe(false);
  });

  it("is a no-op for every non-pixel tool", () => {
    seedA11y();
    const gate = governor.preflight({ toolName: "mouse_click", args: { x: 1, y: 2 } });
    expect(gate.blocked).toBe(false);
  });

  it("the dispatch choke point really calls preflight (production caller pin)", () => {
    const tePath = path.join(process.cwd(), "src", "tool-executor.js");
    const src = fs.readFileSync(tePath, "utf8");
    expect(src).toMatch(/perceptionGovernor\.preflight\(/);
    // and the refusal is returned, not merely logged
    expect(src).toMatch(/screenshotSkipped:\s*true/);
  });
});
