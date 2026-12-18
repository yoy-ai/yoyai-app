/**
 * row 258 [A6/FAILOVER-TOAST-LEAKS-INTERNAL-SENTINEL] regression pin
 *
 * Defect (observed live, quota run 18:59:48-19:00:18Z, DOM node
 * "toast failover-toast"): with a single configured provider returning
 * 429 insufficient_quota the user-visible toast read EXACTLY
 *   "⚡ mock-model unavailable — switching to error"
 * "error" is the INTERNAL sentinel for "there is no next provider". It was
 * rendered as a provider name — naming a destination that does not exist and
 * telling the user nothing actionable.
 *
 * THREE owners pinned here:
 *   1. resolveNextLabel must return null (no destination) instead of a sentinel.
 *   2. cascade-failover must not emit a hint / stamp cascadeFailover.to with a
 *      sentinel.
 *   3. the renderer must gate every failover-toast arm on a terminal check.
 *
 * Fails on pre-fix main (resolveNextLabel returned "error"; renderer had no gate).
 */
const fs = require("fs");
const path = require("path");

const RECOVERY = path.resolve(__dirname, "../../runtime/sdk/provider-failure-recovery.js");
const CASCADE = path.resolve(__dirname, "../../runtime/sdk/cascade-failover.js");
const RENDERER = path.resolve(__dirname, "../../renderer/js/index-inline-ipc-listeners.js");

const { resolveNextLabel } = require(RECOVERY);
const recoverySrc = fs.readFileSync(RECOVERY, "utf8");
const cascadeSrc = fs.readFileSync(CASCADE, "utf8");
const rendererSrc = fs.readFileSync(RENDERER, "utf8");

const SENTINELS = ["error", "none", "null", "undefined", "unknown", "all-failed", "false", "0"];

describe("row 258: failover toast must never name an internal sentinel", () => {
  it('L1 behaviour: sentinel destination resolves to null, never "error"', () => {
    // selectModel stands in for the engine returning a placeholder label.
    const selectModelReturningSentinel = () => ({
      label: "error",
      provider: "error",
      modelName: "none",
      selectedEntry: { provider: "error" },
    });
    const got = resolveNextLabel({
      config: { apiKeys: [{ provider: "error", model: "none" }] },
      text: "hi",
      skipEntries: new Set(),
      sticky: null,
      failedLabel: "mock-model",
      selectModel: selectModelReturningSentinel,
      applyCircuitBreaker: (keys) => keys,
    });
    expect(got).toBeNull();
  });

  it("L2 behaviour: a REAL next provider label still passes through untouched", () => {
    const got = resolveNextLabel({
      config: { apiKeys: [{ provider: "deepseek", model: "deepseek-chat" }] },
      text: "hi",
      skipEntries: new Set(),
      sticky: null,
      failedLabel: "mock-model",
      selectModel: () => ({ label: "deepseek-chat", selectedEntry: {} }),
      applyCircuitBreaker: (keys) => keys,
    });
    expect(got).toBe("deepseek-chat");
  });

  it("L3 behaviour: every sentinel spelling is rejected", () => {
    for (const label of SENTINELS) {
      const got = resolveNextLabel({
        config: { apiKeys: [{}] },
        text: "hi",
        skipEntries: new Set(),
        sticky: null,
        failedLabel: "mock-model",
        selectModel: () => ({ label, selectedEntry: {} }),
        applyCircuitBreaker: (keys) => keys,
      });
      expect(got).toBeNull();
    }
  });

  it("L4 source pin: cascade-failover only hints when a destination exists", () => {
    expect(cascadeSrc).toMatch(/if\s*\(nextLabel && typeof this\.onFailoverHint === "function"\)/);
    expect(cascadeSrc).toMatch(/const _failoverHint = nextLabel\s*\n?\s*\?/);
    // the pre-fix unconditional hint must be gone
    expect(cascadeSrc).not.toMatch(/^\s*const _failoverHint = `> ⚡ \*\*Auto-switching.*$/m);
  });

  it("L5 source pin: renderer gates the toast on a terminal check, not a bare truthiness test", () => {
    expect(rendererSrc).toMatch(/_isTerminalFailoverTarget/);
    expect(rendererSrc).toMatch(/if\s*\(_isTerminalFailoverTarget\(data\.to\)\)/);
    // the pre-fix gate must be gone
    expect(rendererSrc).not.toMatch(/if\s*\(data\.to === "all-failed" \|\| !data\.to\)/);
  });
});
