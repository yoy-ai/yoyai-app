// tier2-thread-usage.test.js — Tier 2-1: per-thread token attribution + USD estimate
// Verifies TokenBudgetManager extensions (observability-only, never gates) and
// the agent.run threadId pass-through contract.
const { describe, test, expect } = globalThis;

const path = require("path");
const os = require("os");
const fs = require("fs");

const TokenBudgetManager = require("../../billing/token-budget-manager");

function freshManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t2-"));
  const mgr = new TokenBudgetManager({ dataDir: dir, tier: "power_user" });
  return { mgr, dir };
}

describe("Tier2-1 per-thread usage attribution", () => {
  test("recordUsage without meta → identical legacy behaviour (no byThread)", async () => {
    const { mgr, dir } = freshManager();
    await mgr.load();
    await mgr.recordUsage(1000, "test-model", "direct");
    expect(mgr.usageData.used).toBe(1000);
    expect(mgr.usageData.byThread).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("recordUsage with threadId → per-thread tokens, calls, models, persistence", async () => {
    const { mgr, dir } = freshManager();
    await mgr.load();
    await mgr.recordUsage(500, "glm-5.3", "direct", { threadId: "topic-1", inputTokens: 400, outputTokens: 100 });
    await mgr.recordUsage(300, "glm-5.3", "direct", { threadId: "topic-1", inputTokens: 250, outputTokens: 50 });
    await mgr.recordUsage(900, "deepseek", "direct", { threadId: "topic-2", inputTokens: 800, outputTokens: 100 });

    const t1 = mgr.getThreadUsage("topic-1");
    expect(t1.tokens).toBe(800);
    expect(t1.calls).toBe(2);
    expect(t1.inputTokens).toBe(650);
    expect(t1.outputTokens).toBe(150);
    expect(t1.models["glm-5.3"]).toBe(800);

    const t2 = mgr.getThreadUsage("topic-2");
    expect(t2.tokens).toBe(900);
    expect(t2.calls).toBe(1);

    // Unknown thread → zeros, never throws
    expect(mgr.getThreadUsage("nope").tokens).toBe(0);

    // Persistence: new manager on same file sees the same thread data
    const mgr2 = new TokenBudgetManager({ dataDir: dir, tier: "power_user" });
    await mgr2.load();
    expect(mgr2.getThreadUsage("topic-1").tokens).toBe(800);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("USD estimate uses registry pricing when available (glm-5.3 = 1.4/4.4 per 1M)", async () => {
    const { mgr, dir } = freshManager();
    await mgr.load();
    // 1M input + 1M output on glm-5.3 → 1.4 + 4.4 = 5.8 USD
    await mgr.recordUsage(2_000_000, "glm-5.3", "direct", {
      threadId: "usd-check",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    const t = mgr.getThreadUsage("usd-check");
    expect(t.estCostUsd).toBeGreaterThan(5.7);
    expect(t.estCostUsd).toBeLessThan(5.9);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("unknown model pricing → cost stays 0, tokens still counted (never throws)", async () => {
    const { mgr, dir } = freshManager();
    await mgr.load();
    await mgr.recordUsage(5000, "nonexistent-model-xyz", "direct", {
      threadId: "t",
      inputTokens: 5000,
      outputTokens: 0,
    });
    const t = mgr.getThreadUsage("t");
    expect(t.tokens).toBe(5000);
    expect(t.estCostUsd).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("Tier2-1 agent.run threadId contract", () => {
  test("run() accepts threadId without breaking (signature surface)", () => {
    // Static contract: the parameter exists on the run() signature.
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "sdk", "agent.js"), "utf8");
    const INNER_SRC = fs.readFileSync(path.join(__dirname, "..", "..", "runtime", "sdk", "agent-run-inner.js"), "utf8"); // [u209] _runInner moved here
    expect(INNER_SRC).toContain("threadId = null, // Tier 2: per-thread token attribution"); // [u209] moved with _runInner
    // And it flows into budget.recordUsage meta
    // [AME C326] recordUsage moved to token-accounting.js; this._threadId parameterised
    const tokensSrc = fs.readFileSync(
      path.join(__dirname, "..", "..", "runtime", "sdk", "token-accounting.js"),
      "utf8",
    );
    expect(tokensSrc).toContain("threadId: threadId || fallbackThreadId || null");
  });

  test("relay main chat path passes threadId from topic identity", () => {
    // AME C61 family-scope (d15 precedent): the fallback run() call moved to
    // relay-pm-fallback.js — C63: the main+attachment run() calls moved to
    // relay-pm-run.js — count across host + pm parts (4 chat paths total)
    // [BATCH4 2026-11-17] fallback zone split into relay-pm-fallback-steps/
    // (the YAR threadId call now lives in yar-fallback-run.js) — count
    // across the whole logical part, r63 liveZone precedent.
    const stepsDir = path.join(__dirname, "..", "..", "chatroom", "relay-pm-fallback-steps");
    const stepsSrc = fs.existsSync(stepsDir)
      ? fs.readdirSync(stepsDir).filter((f) => f.endsWith(".js"))
          .map((f) => fs.readFileSync(path.join(stepsDir, f), "utf8")).join("")
      : "";
    const src =
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay.js"), "utf8") +
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-fallback.js"), "utf8") +
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-pipeline.js"), "utf8") +
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-run.js"), "utf8") +
      stepsSrc +
      // [batch4 c3 2026-11-17] text-path run() carved to relay-pm-zone-steps/resolve-route.js — family scope
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-zone-steps", "resolve-route.js"), "utf8") +
      // [batch4 2026-11-17] attachment run() moved to relay-pm-zone-steps/execute.js — family scope
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-zone-steps", "execute.js"), "utf8") +
      // [batch4 c2 2026-11-17] both run() request literals unified into
      // relay-pm-zone-steps/shared.js buildYarRequest — the threadId literal
      // now reads `ctx._requestTopicContext?.id` there
      fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-zone-steps", "shared.js"), "utf8");
    // [batch4 c2] single owner for the ZONE lanes: the two zone copies
    // (execute.js + resolve-route.js) collapsed to ONE literal in
    // shared.buildYarRequest. Measured live across the full concat = 2, and the
    // second site is NOT a zone duplicate — it is the separate YAR fallback lane
    // (relay-pm-fallback-steps/yar-fallback-run.js:40, split by batch4 earlier
    // and owned there). So: 2 total = 1 zone owner + 1 fallback owner.
    // Pinned exact — not >= — so a third copy cannot silently return.
    expect(src.match(/threadId: (ctx\.)?_requestTopicContext\?\.id/g)?.length).toBe(2);
    const laneSrc = fs.readFileSync(
      path.join(__dirname, "..", "..", "chatroom", "relay-pm-zone-steps", "execute.js"),
      "utf8",
    ) + fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "relay-pm-zone-steps", "resolve-route.js"), "utf8");
    // both zone lanes must still route their YAR request through the single owner
    expect((laneSrc.match(/shared\.buildYarRequest\(/g) || []).length).toBe(2);
    expect(laneSrc).not.toMatch(/threadId:\s*_?requestTopicContext/);
  });
});
