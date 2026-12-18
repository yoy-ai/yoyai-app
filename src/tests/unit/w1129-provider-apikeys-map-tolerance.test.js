/**
 * [PORT win#976 → mac 2026-11-29] PROVIDER SELECTION MUST TOLERATE A NON-ARRAY apiKeys MAP.
 *
 * Windows measured the defect live: "[SDK:Agent] No provider available:
 * apiKeys is not iterable" was thrown by internal callers (DraftEngine /
 * proactive routines) that hand the SDK a config whose apiKeys is a
 * {provider: entry} map rather than an array — every one surfaced as
 * "Error: ⚠️ No AI provider available" inside a normal-looking bubble.
 *
 * Contract: a malformed caller costs ONE turn, never every turn.
 * Tested through the __orderApiKeysForTest seam (Mac PR #1b) so the test
 * exercises the real normalisation entry, not a copy of it.
 */
import { describe, it, expect } from "vitest";
import providers from "../../runtime/sdk/providers.js";

const { __orderApiKeysForTest } = providers;

describe("provider selection tolerates a non-array apiKeys map (win#976)", () => {
  it("S1: an object map is normalised into entries, not iterated raw", () => {
    const config = {
      apiKeys: {
        zai: { key: "k1", model: "glm-5.3" },
        openai: { key: "k2", model: "gpt-4o-mini" },
      },
    };
    const out = __orderApiKeysForTest(config.apiKeys, config, null, null);
    expect(Array.isArray(out)).toBe(true);
    expect(out.map((e) => e.provider).sort()).toEqual(["openai", "zai"]);
    expect(out.find((e) => e.provider === "zai").model).toBe("glm-5.3");
    expect(out.find((e) => e.provider === "openai").key).toBe("k2");
  });

  it("S2: a bare scalar value in the map becomes { provider, key }", () => {
    const out = __orderApiKeysForTest({ deepseek: "sk-abc" }, {}, null, null);
    expect(Array.isArray(out)).toBe(true);
    expect(out).toEqual([{ provider: "deepseek", key: "sk-abc" }]);
  });

  it("S3: the array shape passes through untouched", () => {
    const arr = [{ provider: "openai", key: "k" }];
    expect(__orderApiKeysForTest(arr, {}, null, null)).toBe(arr);
  });

  it("S4: null / junk / string never throw — an empty list comes back", () => {
    for (const v of [null, undefined, {}, "not-a-list", 0]) {
      expect(Array.isArray(__orderApiKeysForTest(v, {}, null, null))).toBe(true);
    }
    expect(__orderApiKeysForTest("not-a-list", {}, null, null)).toEqual([]);
  });
});
