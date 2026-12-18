/**
 * Context-window FALLBACK = 1M — regression lock (Boss directive 2026-11-09).
 *
 * Intent: an UNKNOWN model is assumed to have a 1M window, not 200K, so sessions
 * [AME C840 re-anchor] aco.js changed in PR #1580; contract pin re-verified.
 * stop compressing ~5x too early ("memory feels weak"). KNOWN model windows must
 * be untouched — the fallback only applies to a genuinely unknown id.
 *
 * This test also pins the safety net contract: the fallback is only safe because
 * failover classifies context-length blowouts and relay learns the true cap.
 */
const fs = require("fs");
const path = require("path");

const { DEFAULT_CONTEXT_WINDOW } = require("../../runtime/sdk/context-defaults");
const { cacheContextWindow } = require("../../runtime/sdk/context-window-cache");
const registryLoader = require("../../ai/registry-loader");
const { ContextWindowRegistry, CONSERVATIVE_DEFAULT } = require("../../runtime/ame/context-window-registry");

const ROOT = path.resolve(__dirname, "../../..");

describe("context-window fallback — 1M (not 200K)", () => {
  it("single source of truth is 1,000,000", () => {
    expect(DEFAULT_CONTEXT_WINDOW).toBe(1000000);
  });

  it("AME registry conservative default is 1M", () => {
    expect(CONSERVATIVE_DEFAULT).toBe(1000000);
  });

  it("cacheContextWindow falls back to 1M for an unknown model", () => {
    const agent = {};
    cacheContextWindow(agent, "totally-unknown-model-zzz", "totally-unknown-model-zzz");
    expect(agent._contextWindow).toBe(1000000);
    expect(agent._contextWindowSource).toBe("default");
  });

  it("registry-loader.getContextWindow returns 1M for an unknown model", () => {
    expect(registryLoader.getContextWindow("totally-unknown-model-zzz")).toBe(1000000);
  });

  it("ACO acoProcess default param IS the 1M constant (static)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/runtime/sdk/aco.js"), "utf8");
    expect(src).toContain("contextWindow = DEFAULT_CONTEXT_WINDOW,");
    expect(src).not.toContain("contextWindow = 200000");
  });
});

describe("context-window fallback — known models are NOT overridden", () => {
  it("claude family stays at 200K (real window)", () => {
    const r = new ContextWindowRegistry();
    const res = r.resolve("claude-sonnet-9-unknown");
    expect(res.window).toBe(200000);
    expect(res.confidence).toBe("family");
  });

  it("glm-5.3 uses 1M (Boss directive 2026-11-09: 2026 mainstream window)", () => {
    const r = new ContextWindowRegistry();
    expect(r.resolve("glm-5.3").window).toBe(1000000);
    expect(r.resolve("glm-5.3").confidence).toBe("exact");
  });

  it("deepseek-flash uses 1M — Boss's active model (directive 2026-11-09)", () => {
    const r = new ContextWindowRegistry();
    expect(r.resolve("deepseek-flash").window).toBe(1000000);
    expect(r.resolve("deepseek-flash").confidence).toBe("exact");
    // provider-prefixed form must ALSO reach 1M (family prefix "deepseek")
    expect(r.resolve("deepseek/deepseek-flash").window).toBe(1000000);
  });

  it("gemini-2.5-pro stays at 1M (real window)", () => {
    const r = new ContextWindowRegistry();
    expect(r.resolve("gemini-2.5-pro").window).toBe(1000000);
  });

  it("live observation still overrides the table", () => {
    const r = new ContextWindowRegistry();
    r.updateObservedContext("glm-5.3", 256000);
    expect(r.resolve("glm-5.3").window).toBe(256000);
    expect(r.resolve("glm-5.3").confidence).toBe("observed");
  });
});

describe("context-window fallback — static pin (no bare 200000 fallback returns)", () => {
  const FILES = [
    "src/runtime/sdk/context-window-cache.js",
    "src/ai/registry-loader.js",
    "src/runtime/sdk/aco.js",
    "src/runtime/sdk/graduated-summarizer.js",
    "src/runtime/sdk/output-cap-clamp.js",
    "src/runtime/sdk/agent-run-inner.js",
    "src/runtime/sdk/gs-history-compression.js",
    "src/chatroom/relay.js",
    "src/chatroom/relay-pm-aco.js",
    "src/chatroom/relay-config-methods.js",
    "src/runtime/ame/context-window-registry.js",
  ];

  it("every fallback site imports the shared constant", () => {
    for (const rel of FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(src).toMatch(/context-defaults/);
      expect(src).toMatch(/DEFAULT_CONTEXT_WINDOW|CONSERVATIVE_DEFAULT = 1000000/);
    }
  });

  it("no bare `|| 200000` fallback survives", () => {
    for (const rel of FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      const offenders = src
        .split("\n")
        .filter((ln) => ln.includes("200000") && ln.replace(/\s/g, "").includes("||"))
        .filter((ln) => !ln.includes("DEFAULT_CONTEXT_WINDOW"));
      expect(offenders).toEqual([]);
    }
  });

  it("safety net still exists: failover classifies context blowouts", () => {
    const failover = fs.readFileSync(path.join(ROOT, "src/ai/failover.js"), "utf8");
    expect(failover).toContain("CONTEXT_LIMIT_PATTERNS");
    expect(failover).toContain("context[\\s_-]");
  });

  it("safety net still exists: relay learns the true cap", () => {
    const relayCfg = fs.readFileSync(path.join(ROOT, "src/chatroom/relay-config-methods.js"), "utf8");
    expect(relayCfg).toContain("_learnEffectiveContextCap");
  });
});
