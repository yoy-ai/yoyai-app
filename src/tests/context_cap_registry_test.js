"use strict";

/**
 * context-cap-registry.test.js — B1/B2 regression (2026-09-25)
 *
 * Root cause: the model registry over-reported context windows (e.g. glm-5.3 =
 * 1,000,000) so relay._getContextWindowForModel() returned the registry value
 * first and unconditionally. ACO util stayed ~0.25, trimming never fired, and
 * the provider hard-rejected with context_length_exceeded — a dead end.
 *
 * Fixes under test:
 *   B1 — resolver takes min(registry, API-probe, learned) — never over-estimates.
 *   B2 — learnCap() records a real ceiling (90% of the rejected request size)
 *        and never lets a larger value win.
 */

const assert = require("assert");
const { test } = require("node:test");
const capReg = require("../runtime/sdk/context-cap-registry");

function makeRelay() {
  // Minimal stand-in for ChatroomRelay — we only exercise the resolvers.
  const proto = {};
  const { applyConfigMethods } = require("../chatroom/relay-config-methods");
  applyConfigMethods(proto);
  const relay = Object.create(proto);
  relay._contextWindowCache = new Map();
  relay._effectiveContextCap = new Map();
  relay.modelRegistry = {
    getModel(provider, model) {
      if (provider === "zai" && model === "glm-5.3") {
        return { limits: { contextWindow: 1000000 } };
      }
      return null;
    },
  };
  return relay;
}

test("B1: registry-only still returns registry value", () => {
  const r = makeRelay();
  assert.strictEqual(r._getContextWindowForModel("zai", "glm-5.3"), 1000000);
});

test("B1: API probe SMALLER than registry wins (min)", () => {
  const r = makeRelay();
  r._contextWindowCache.set("zai/glm-5.3", 128000);
  assert.strictEqual(r._getContextWindowForModel("zai", "glm-5.3"), 128000);
});

test("B1: API probe LARGER than registry does not override registry", () => {
  const r = makeRelay();
  r._contextWindowCache.set("zai/glm-5.3", 2000000);
  assert.strictEqual(r._getContextWindowForModel("zai", "glm-5.3"), 1000000);
});

test("B2: learnCap records 90% of the rejected size", () => {
  capReg._reset();
  const v = capReg.learnCap("zai", "glm-5.3", 400000);
  assert.strictEqual(v, 360000);
  assert.strictEqual(capReg.getCap("zai", "glm-5.3"), 360000);
});

test("B2: learned cap never grows (keeps the smallest)", () => {
  capReg._reset();
  capReg.learnCap("zai", "glm-5.3", 400000); // 360000
  const v2 = capReg.learnCap("zai", "glm-5.3", 900000); // would be 810000
  assert.strictEqual(v2, 360000);
});

test("B2: learned cap makes the resolver trim below registry (the core fix)", () => {
  capReg._reset();
  const r = makeRelay();
  // Before learning, resolver trusts the (wrong) 1M registry value.
  assert.strictEqual(r._getContextWindowForModel("zai", "glm-5.3"), 1000000);
  // Provider rejects a ~400K request → learn 360K.
  r._learnEffectiveContextCap("zai", "glm-5.3", 400000);
  // Now the resolver must return the learned cap, not 1M.
  assert.strictEqual(r._getContextWindowForModel("zai", "glm-5.3"), 360000);
});

test("B2: learnCap ignores bad input", () => {
  capReg._reset();
  assert.strictEqual(capReg.learnCap("", "m", 1000), null);
  assert.strictEqual(capReg.learnCap("p", "", 1000), null);
  assert.strictEqual(capReg.learnCap("p", "m", 0), null);
  assert.strictEqual(capReg.getCap("p", "m"), null);
});

test("B2: cap has an 8K floor (never absurdly tiny)", () => {
  capReg._reset();
  const v = capReg.learnCap("p", "m", 1000);
  assert.strictEqual(v, 8000);
});
