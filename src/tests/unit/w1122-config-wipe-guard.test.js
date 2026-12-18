// [w1122 CONFIG] Two config-layer regressions found on 2026-11-22:
//  1. an EMPTY collection in an incoming save wiped a non-empty section on disk
//     (Ivan 7168 B -> 1316 B, apiKeys: {}, chat dead with
//     "allKeys.map is not a function"); and
//  2. legacy map-shaped apiKeys/trustedSources reached consumers that iterate
//     arrays, so Test-all threw "keys is not iterable" and auto-trust threw
//     "config.trustedSources.filter is not a function".
// If this file goes red, config keys can be silently destroyed on save.
const { applySectionWipeGuard, isEmptyCollection } = require("../../runtime/config-wipe-guard.js");

describe("config wipe guard", () => {
  test("an omitted critical section is preserved from disk", () => {
    const disk = { apiKeys: [{ provider: "deepseek", key: "enc" }], ui: { theme: "dark" } };
    const incoming = { models: [], settings: {} };
    expect(applySectionWipeGuard(incoming, disk).preserved).toEqual(["apiKeys", "ui"]);
    expect(incoming.apiKeys).toEqual(disk.apiKeys);
  });

  test("an EMPTY value over a non-empty section is a wipe and is blocked", () => {
    const disk = { apiKeys: [{ provider: "deepseek", key: "enc" }], routing: { mode: "auto" } };
    const incoming = { apiKeys: {}, routing: [] };
    expect(applySectionWipeGuard(incoming, disk).preserved).toEqual(["apiKeys", "routing"]);
    expect(incoming.apiKeys).toEqual(disk.apiKeys);
    expect(incoming.routing).toEqual(disk.routing);
  });

  test("the 2026-11-22 payload shape (empty collections, no models) cannot wipe keys", () => {
    const disk = {
      apiKeys: [
        { provider: "deepseek", key: "enc" },
        { provider: "openai", key: "enc2" },
      ],
      personality: { name: "Ivan" },
      routing: { mode: "auto" },
      ui: { theme: "dark" },
    };
    const incoming = { security: {}, skills: {}, apiKeys: {}, routing: {}, ui: {}, personality: {} };
    applySectionWipeGuard(incoming, disk);
    expect(incoming.apiKeys).toHaveLength(2);
    expect(incoming.personality.name).toBe("Ivan");
  });

  test("a genuinely empty section may still be written when clearing is explicit", () => {
    const disk = { apiKeys: [{ provider: "deepseek", key: "enc" }] };
    const incoming = { apiKeys: [] };
    applySectionWipeGuard(incoming, disk, { allowClear: ["apiKeys"] });
    expect(incoming.apiKeys).toEqual([]);
  });

  test("a non-empty incoming section wins (normal edit path)", () => {
    const disk = { apiKeys: [{ provider: "a", key: "1" }] };
    const incoming = { apiKeys: [{ provider: "b", key: "2" }] };
    applySectionWipeGuard(incoming, disk);
    expect(incoming.apiKeys).toEqual([{ provider: "b", key: "2" }]);
  });

  test("isEmptyCollection only accepts real collections", () => {
    expect(isEmptyCollection({})).toBe(true);
    expect(isEmptyCollection([])).toBe(true);
    expect(isEmptyCollection("")).toBe(false);
    expect(isEmptyCollection([1])).toBe(false);
    expect(isEmptyCollection({ a: 1 })).toBe(false);
    expect(isEmptyCollection(undefined)).toBe(false);
  });
});
