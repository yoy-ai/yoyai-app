/**
 * smart-router-key-shape.test.js — pins launch-backlog row 330.
 *
 * DEFECT (measured live 2026-11-21): after a restart the chat died with
 *   TypeError: allKeys.map is not a function
 * because routing/smart-router.resolve() guarded the input like this:
 *
 *     if (!Array.isArray(apiKeys) || apiKeys.length === 0) {
 *       return { orderedKeys: apiKeys || [], activeRouteKey: "none", reason: "no-keys" };
 *     }
 *
 * It detected a non-array and then RETURNED it. Downstream code trusted orderedKeys to be an array and called .map on
 * it, so a config-shape problem on disk became a chat that silently cannot answer.
 *
 * CONTRACT: resolve() always returns orderedKeys as an ARRAY. A legacy object-map shape is converted (with a warning)
 * rather than dropped, and anything else becomes an empty array so the existing "no provider configured" path runs.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const MOD = path.resolve(__dirname, "../../chatroom/smart-router.js");
const SmartRouterModule = require(MOD);
const SmartRouter = SmartRouterModule.SmartRouter || SmartRouterModule;

const router = () => new SmartRouter();

test("K1: a plain array passes through unchanged", () => {
  const keys = [{ provider: "deepseek", key: "k1", model: "deepseek-flash" }];
  const res = router().resolve(keys, {});
  assert.ok(Array.isArray(res.orderedKeys));
  assert.equal(res.orderedKeys.length, 1);
  assert.equal(res.orderedKeys[0].key, "k1");
});

test("K2: the legacy object-map shape is converted to an array (this is the restart case)", () => {
  const objectMap = {
    deepseek: { provider: "deepseek", key: "k1", model: "deepseek-flash" },
    openai: { provider: "openai", key: "k2", model: "gpt-4o-mini" },
  };
  const res = router().resolve(objectMap, {});
  assert.ok(Array.isArray(res.orderedKeys), "orderedKeys must never be the object it rejected");
  assert.equal(res.orderedKeys.length, 2);
  assert.ok(res.orderedKeys.every((k) => k && typeof k.key === "string"));
  assert.deepEqual(
    res.orderedKeys.map((k) => k.provider).sort(),
    ["deepseek", "openai"],
  );
});

test("K3: an envelope with .keys is unwrapped", () => {
  const res = router().resolve({ keys: [{ provider: "deepseek", key: "k1" }] }, {});
  assert.equal(res.orderedKeys.length, 1);
});

test("K4: null / undefined / a string never throw and never return a non-array", () => {
  for (const bad of [null, undefined, "sk-oops", 42]) {
    const res = router().resolve(bad, {});
    assert.ok(Array.isArray(res.orderedKeys), `input ${String(bad)} must yield an array`);
    assert.equal(res.orderedKeys.length, 0);
    assert.equal(res.activeRouteKey, "none");
  }
});

test("K5: downstream .map over orderedKeys always works — the actual failure mode", () => {
  // This is precisely what relay-pm-dispatch does to the router's output.
  for (const input of [[], null, { deepseek: { key: "k" } }, "junk"]) {
    const res = router().resolve(input, {});
    assert.doesNotThrow(() => res.orderedKeys.map((k) => k.key), "allKeys.map must never throw");
  }
});
