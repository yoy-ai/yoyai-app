/**
 * D04-F001 — context budget / request-size estimation consistency.
 *
 * FAIL-FIRST PROOF (regression for the bug fixed 2026-10-12):
 * agent.js sized each request with a flat `len / 4` before feeding
 * contextCapRegistry.learnCap(). The R09 calibration (GLM-measured) is
 * 5.0 Latin / 1.1 CJK chars-per-token, so `/4` UNDER-counted CJK by ~3.6x.
 * On a real context_length_exceeded rejection for a CJK-heavy request, the
 * learned ceiling was therefore stored far below the model's true window and
 * persisted to disk → ACO over-trimmed history permanently (premature
 * compression / conversation loss for Cantonese/Chinese users).
 *
 * The fix routes request sizing through the same CJK-aware estimator as
 * preflight / offloader / ACO via `estimateRequestTokens`.
 *
 * Uses Vitest globals (describe/it/expect) — matches sibling unit tests.
 */
const offloader = require("../../runtime/sdk/tool-result-offloader.js");
const capRegistry = require("../../runtime/sdk/context-cap-registry.js");

const { estimateRequestTokens } = offloader;

// Simulate the OLD behaviour for comparison only (not shipped in prod path).
const flatSlashFour = (str) => Math.ceil(String(str).length / 4);

describe("D04-F001 — request-size estimation must be CJK-calibrated", () => {
  it("estimateRequestTokens is exported and sums system prompt + messages", () => {
    expect(typeof estimateRequestTokens).toBe("function");
    const sys = "a".repeat(500); // ~100 tok @5.0
    const msgs = [{ role: "user", content: "b".repeat(1000) }]; // ~200 tok
    const total = estimateRequestTokens(sys, msgs);
    expect(total).toBeGreaterThanOrEqual(300);
    // Must NOT be the old flat /4 figure.
    expect(total).not.toBe(flatSlashFour(sys) + flatSlashFour(JSON.stringify(msgs)));
  });

  it("CJK-heavy request is priced ABOVE the flat /4 estimate (old code under-counted)", () => {
    const cjk = "\u6e2c\u8a66".repeat(2000); // 4000 CJK chars
    const calibrated = estimateRequestTokens(cjk, "");
    const old = flatSlashFour(cjk);
    // Real CJK ≈ 4000 / 1.1 ≈ 3636 tok; flat/4 would say only 1000.
    expect(calibrated).toBeGreaterThan(old * 3);
    expect(calibrated).toBeGreaterThan(3000);
  });

  it("mixed Latin+CJK text is not under-counted either", () => {
    const mixed = "hello world \u4e0b\u5348\u597d ".repeat(500);
    const calibrated = estimateRequestTokens(mixed, "");
    const old = flatSlashFour(mixed);
    expect(calibrated).toBeGreaterThan(old);
  });

  it("empty / null inputs never throw and stay negligible", () => {
    // Empty serialized arrays ("[]") cost 1 estimated token — harmless; the
    // contract is only "never throw, never blow up the estimate".
    expect(estimateRequestTokens("", "")).toBeLessThan(5);
    expect(estimateRequestTokens(null, null)).toBeLessThan(5);
    expect(estimateRequestTokens(undefined, undefined)).toBeLessThan(5);
  });

  it("learnCap stores a realistic ceiling for a CJK overflow (not a ~3x-too-low cap)", () => {
    capRegistry._reset();
    const provider = "d04-test-provider";
    const model = "cjk-model";

    // A CJK request whose REAL size is ~120000 tokens (≈132000 CJK chars).
    const cjkPayload = "\u6e2c".repeat(132000);

    // What agent.js now sends to learnCap (calibrated):
    const calibrated = estimateRequestTokens(cjkPayload, "");
    const cap = capRegistry.learnCap(provider, model, calibrated);

    // Real≈120000 → learned cap should be ≈108000 (0.9x), nowhere near the
    // old flat/4 result of ~33000 that would have thrashed long CJK sessions.
    expect(cap).toBeGreaterThan(90000);

    // Show what the OLD formula would have produced (documents the defect).
    const oldEstimate = flatSlashFour(cjkPayload);
    expect(oldEstimate).toBeLessThan(40000);
    expect(cap).toBeGreaterThan(oldEstimate * 2);

    capRegistry._reset();
  });
});
