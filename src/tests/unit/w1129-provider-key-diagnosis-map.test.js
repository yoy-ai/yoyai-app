/**
 * [PORT win#985 → mac 2026-11-29] DIAGNOSTICS MUST NEVER THROW ON AN apiKeys MAP.
 *
 * Windows measured the defect live: internal callers (Morning Briefing,
 * DraftEngine, proactive routines) pass config.apiKeys as a {provider: entry}
 * OBJECT map, and `for (const entry of apiKeys || [])` threw
 * "(apiKeys || []) is not iterable" — which the caller surfaced as a
 * user-visible "No AI provider available" bubble.
 *
 * Contract (diagnostics-only change, no routing decision touched):
 *   - an object map is iterated as entries (provider from the map KEY)
 *   - the array shape keeps working exactly as before
 *   - null / junk / empty never throw
 *   - unusableKeysError still prefixes "No AI provider configured"
 *     (cascade-failover.js regex-matches it — keep it)
 */
import { describe, it, expect } from "vitest";
import diag from "../../runtime/sdk/provider-key-diagnosis.js";

describe("provider-key-diagnosis tolerates an apiKeys object map (win#985)", () => {
  it("M1: an object map is iterated, not thrown at", () => {
    const out = diag.buildSavedKeyDiagnostics({ openai: { key: "" }, ollama: { key: "local" } });
    expect(Array.isArray(out)).toBe(true);
    expect(out.length).toBe(1); // only the empty-keyed cloud entry is a problem
    expect(out[0]).toMatch(/openai/);
  });

  it("M2: the array shape keeps working exactly as before", () => {
    const out = diag.buildSavedKeyDiagnostics([{ provider: "openai", key: "" }]);
    expect(out.length).toBe(1);
    expect(out[0]).toMatch(/EMPTY key/);
  });

  it("M3: map entries carry the provider name from the KEY, not from the value", () => {
    const out = diag.buildSavedKeyDiagnostics({ notaprovider: { key: "abc" } });
    expect(out.length).toBe(1); // unrecognised provider must still be reported
    expect(out[0]).toMatch(/notaprovider/);
  });

  it("M4: null / junk / empty never throw", () => {
    for (const v of [null, undefined, "", 0, "nope", {}]) {
      expect(diag.buildSavedKeyDiagnostics(v)).toEqual([]);
    }
  });

  it("M5: unusableKeysError keeps the load-bearing prefix", () => {
    expect(diag.unusableKeysError({ ollama: { key: "local" } })).toBeNull();
    const err = diag.unusableKeysError({ openai: { key: "" } });
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/No AI provider configured/);
  });
});
