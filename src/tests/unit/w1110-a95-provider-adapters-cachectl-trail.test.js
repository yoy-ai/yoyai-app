/**
 * [W1110-A95 2026-11-10 silent-catch sweep] callAnthropic tools cache_control
 * assignment was guarded by `catch (_) {}` (L334).
 *
 * WHY IT MATTERS: the last-tool cache_control is a pure token-optimisation
 * (est. 5-15% input-token saving on Anthropic). If the assignment throws
 * (frozen object, non-object tools entry, helper regression), the request
 * still goes out — correct — but the saving silently vanished with zero
 * trail. Debugging "why did my cache hit-rate drop" was impossible.
 *
 * Fix style follows the file's own precedent (logger.debug + [Engine] prefix,
 * cf. L53/L91/L167/L273). Zero behaviour change: same return shapes, the
 * assignment itself is untouched, only the catch now leaves a bounded trail.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/ai/provider-adapters.js");
const source = fs.readFileSync(SRC, "utf8");

describe("W1110-A95 — provider-adapters tools cache_control trail", () => {
  it("A95-1 source: the tools cache_control catch carries a bounded logger.debug trail", () => {
    const m = source.match(/logger\.debug\(`\[Engine\] Anthropic: tools cache_control skipped: \$\{[^}]+\}`\)/);
    expect(m).toBeTruthy();
  });

  it("A95-2 source: trail is bounded — message only, no stringify, no stack", () => {
    // the trail line must not JSON.stringify the error or append a stack
    const line = source.split("\n").find((l) => l.includes("tools cache_control skipped"));
    expect(line).toBeTruthy();
    expect(line).not.toMatch(/JSON\.stringify/);
    expect(line).not.toMatch(/\.stack/);
  });

  it("A95-3 source: the guarded assignment itself is untouched", () => {
    // the optimisation must still be attempted on the LAST tool
    expect(source).toMatch(/body\.tools\[body\.tools\.length - 1\]\.cache_control = anthropicCacheControl\(model\);/);
  });

  it("A95-4 anti-regression: no fully-silent catch remains in provider-adapters.js", () => {
    expect(source).not.toMatch(/catch\s*\(_\)\s*\{\s*\}/);
  });

  it("A95-5 behaviour: module still exports the same surface", () => {
    const mod = require(SRC);
    expect(typeof mod.callAnthropic).toBe("function");
    expect(typeof mod.callOpenAICompatible).toBe("function");
    expect(Object.keys(mod).sort()).toEqual(["callAnthropic", "callOpenAICompatible"]);
  });
});
