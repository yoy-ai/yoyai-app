/**
 * failover silent-catch observability pins (Eric Chan, 2026-11-09)
 *
 * The 2026-11-09 silent-catch sweep made three audit-flagged EMPTY catches in
 * cascade-failover.js / provider-failure-recovery.js observable (logger.debug)
 * while preserving every existing contract. These pins guard BOTH halves:
 * the diagnostic trail must appear, AND the fail-open contract must never
 * change — a "fixed" catch that starts throwing would break the cascade
 * itself (the one thing these paths exist to protect).
 *
 * NOTE (module identity): deliberately CommonJS. The production modules load
 * the logger via require(); stubbing an ESM-imported logger copy would test
 * a different module instance and silently pass nothing (same trap as
 * api-health-balance-observability.test.js).
 */
const { performCascadeFailover } = require("../../runtime/sdk/cascade-failover.js");
const { learnContextCap, resolveNextLabel } = require("../../runtime/sdk/provider-failure-recovery.js");
const logger = require("../../runtime/logger.js");

function collectDebug() {
  const lines = [];
  const orig = logger.debug;
  logger.debug = (...args) => lines.push(args.join(" "));
  return { lines, restore: () => (logger.debug = orig) };
}

describe("failover silent-catch observability pins (2026-11-09 sweep)", () => {
  it("learnContextCap: registry.learnCap throwing still returns false + leaves a debug trail (injected logger)", () => {
    const trail = [];
    const r = learnContextCap({
      error: { message: "This model's maximum context length is 128000 tokens" },
      provider: "glm",
      modelName: "glm-5.3",
      estimatedTokens: 200000,
      registry: {
        learnCap: () => {
          throw new Error("registry write locked");
        },
      },
      logger: { warn: () => {}, debug: (...a) => trail.push(a.join(" ")) },
    });
    expect(r).toBe(false); // fail-open: cap NOT learned, overflow path proceeds
    expect(trail.some((l) => l.includes("learnCap threw") && l.includes("glm/glm-5.3"))).toBe(true);
  });

  it("learnContextCap: injected logger absent still returns false without throwing (module logger trail)", () => {
    const { lines, restore } = collectDebug();
    try {
      const r = learnContextCap({
        error: { message: "context_length_exceeded" },
        provider: "p",
        modelName: "m",
        estimatedTokens: 1,
        registry: {
          learnCap: () => {
            throw new Error("boom");
          },
        },
      });
      expect(r).toBe(false);
      expect(lines.some((l) => l.includes("learnCap threw"))).toBe(true);
    } finally {
      restore();
    }
  });

  it("learnContextCap: non-overflow error never touches the registry", () => {
    let called = 0;
    const r = learnContextCap({
      error: { message: "401 unauthorized" },
      provider: "p",
      modelName: "m",
      registry: {
        learnCap: () => {
          called++;
        },
      },
      logger: { warn: () => {}, debug: () => {} },
    });
    expect(r).toBe(false);
    expect(called).toBe(0);
  });

  it("resolveNextLabel: selectModel throwing still returns 'next AI' + leaves a debug trail", () => {
    const { lines, restore } = collectDebug();
    try {
      const label = resolveNextLabel({
        config: { apiKeys: [{}] },
        text: "hi",
        skipEntries: new Set(),
        sticky: undefined,
        failedLabel: "a/b",
        selectModel: () => {
          throw new Error("all keys exhausted");
        },
        applyCircuitBreaker: (keys) => keys,
      });
      expect(label).toBe("next AI"); // fail-open contract unchanged
      expect(lines.some((l) => l.includes("selectModel threw") && l.includes("next AI"))).toBe(true);
    } finally {
      restore();
    }
  });

  it("resolveNextLabel: healthy resolution still disambiguates same-label keys (no trail needed)", () => {
    const { lines, restore } = collectDebug();
    try {
      // NOTE: indexOf is reference equality — selectedEntry must BE an
      // apiKeys member for the "(key #N)" disambiguation to fire.
      const entry2 = { id: 2 };
      const label = resolveNextLabel({
        config: { apiKeys: [{ id: 1 }, entry2] },
        text: "hi",
        skipEntries: new Set(),
        sticky: undefined,
        failedLabel: "a/b",
        selectModel: () => ({ label: "a/b", provider: "a", modelName: "b", selectedEntry: entry2 }),
        applyCircuitBreaker: (keys) => keys,
      });
      expect(label).toBe("a/b (key #2)");
      expect(lines.some((l) => l.includes("selectModel threw"))).toBe(false);
    } finally {
      restore();
    }
  });

  it("performCascadeFailover: onFailoverHint callback throwing does NOT break the cascade + leaves a debug trail", async () => {
    const { lines, restore } = collectDebug();
    try {
      const noop = () => {};
      const retryResult = await performCascadeFailover.call(
        {
          config: { apiKeys: [] },
          onFailoverHint: () => {
            throw new Error("UI hook detached");
          },
          run: async () => ({ content: "recovered from fallback", provider: "deepseek" }),
        },
        {
          e: new Error("429 quota exceeded"),
          selected: { label: "glm/glm-5.3", provider: "glm", modelName: "glm-5.3", selectedEntry: { id: "k1" } },
          text: "hi",
          attachments: [],
          history: [],
          source: "test",
          onStream: noop,
          onStep: noop,
          thinkDepth: undefined,
          contextUtilization: undefined,
          compressionTier: undefined,
          _skipEntries: new Set(),
          _sticky: undefined,
          _cascadeAttempt: 0,
          buildCascadeSkipSet: () => new Set(),
          resolveNextLabel: () => "deepseek/deepseek-chat",
          selectModel: noop,
          applyCircuitBreaker: (keys) => keys,
        },
      );
      // fail-open contract: cascade completes and prepends the hint
      expect(retryResult.content).toContain("recovered from fallback");
      expect(retryResult.cascadeFailover.from).toBe("glm/glm-5.3");
      expect(retryResult.cascadeFailover.to).toBe("deepseek");
      expect(lines.some((l) => l.includes("onFailoverHint callback threw") && l.includes("UI hook detached"))).toBe(
        true,
      );
    } finally {
      restore();
    }
  });
});
