/**
 * [C772 刀A] callAIWithTools budget pre-flight tests.
 * Boss directive 2026-11-08: TBM usage-layer optimization — the tool-loop
 * path had ZERO budget coverage while callAI had a v1.5.162 pre-flight.
 * This pins: soft-landing (healthy account never touched), hard-stop only at
 * true exhaustion (>=95% / free tier), 80% warns without blocking, and
 * zero behavior change when tokenBudgetManager is absent.
 * Red-line: system prompt untouched — these tests never read/modify prompts.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { mkTmpDir } from "../helpers/tmp-dir.js";
const require = createRequire(import.meta.url);

const { applyAIMethods } = require("../../chatroom/relay-ai-methods.js");
const TokenBudgetManager = require("../../billing/token-budget-manager.js");

const tmpDir = () => mkTmpDir("c772-preflight-");

function makeRelay(tbm) {
  const proto = {};
  applyAIMethods(proto);
  const relay = Object.create(proto);
  if (tbm) relay.tokenBudgetManager = tbm;
  return relay;
}

const CALL_ARGS = [
  "test-key",
  "gpt-4o",
  "hello",
  "system-prompt-untouched",
  "openai",
  [], // tools
  [], // attachments
  null, // routePlan
  null, // preflight
  { endpoint: "https://example.test/v1/chat/completions" },
];

describe("[C772 刀A] callAIWithTools budget pre-flight", () => {
  let realFetch, fetchCalls;
  let dir;

  beforeEach(() => {
    dir = tmpDir();
    fetchCalls = 0;
    realFetch = global.fetch;
    global.fetch = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        json: async () => ({
          choices: [{ finish_reason: "stop", message: { content: "tool-loop-ok" } }],
        }),
      };
    };
  });

  afterEach(() => {
    global.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("healthy account: pre-flight passes through, zero behavior change", async () => {
    const relay = makeRelay({
      tier: "pro_basic",
      isWithinBudget: async () => ({ allowed: true, reason: "Within budget" }),
      shouldDowngrade: async () => ({ downgrade: false, suggestedTier: "cloud_premium" }),
    });
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.response).toBe("tool-loop-ok");
    expect(result.budgetBlocked).toBeUndefined();
    expect(fetchCalls).toBe(1); // loop ran exactly as before
  });

  it(">=95% budget: blocked BEFORE any spend (no fetch)", async () => {
    const relay = makeRelay({
      tier: "pro_basic",
      isWithinBudget: async () => ({ allowed: true, reason: "Within budget" }),
      shouldDowngrade: async () => ({
        downgrade: true,
        suggestedTier: "local",
        reason: "Budget >95% — switching to local model",
      }),
    });
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.budgetBlocked).toBe(true);
    expect(result.response).toContain("Token budget exhausted");
    expect(fetchCalls).toBe(0); // zero spend
  });

  it("80% band: warns only — call proceeds (soft landing)", async () => {
    const relay = makeRelay({
      tier: "pro_basic",
      isWithinBudget: async () => ({ allowed: true, reason: "Within budget" }),
      shouldDowngrade: async () => ({
        downgrade: true,
        suggestedTier: "cloud_basic",
        reason: "Budget >80% — switching to efficient cloud model",
      }),
    });
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.response).toBe("tool-loop-ok"); // NOT blocked
    expect(result.budgetBlocked).toBeUndefined();
    expect(fetchCalls).toBe(1);
  });

  it("free tier: blocked before spend", async () => {
    const relay = makeRelay({
      tier: "free",
      isWithinBudget: async () => ({
        allowed: false,
        reason: "Free tier uses local AI only",
        suggestedModel: "local",
      }),
      shouldDowngrade: async () => ({ downgrade: true, suggestedTier: "local" }),
    });
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.budgetBlocked).toBe(true);
    expect(fetchCalls).toBe(0);
  });

  it("no tokenBudgetManager: identical legacy behavior (zero risk to BYO-key users)", async () => {
    const relay = makeRelay(null);
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.response).toBe("tool-loop-ok");
    expect(result.budgetBlocked).toBeUndefined();
    expect(fetchCalls).toBe(1);
  });

  it("REAL TBM integration: pro_basic at 96% usage → blocked, zero spend", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "pro_basic" }); // 500k budget
    await tbm.load();
    await tbm.recordUsage(480000, "glm-5.3", "direct"); // 96%
    const relay = makeRelay(tbm);
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.budgetBlocked).toBe(true);
    expect(fetchCalls).toBe(0);
    // usage untouched by the blocked call — no spend recorded
    expect(tbm.usageData.used).toBe(480000);
  });

  it("REAL TBM integration: unlimited tier never blocked (C771b alias holds)", async () => {
    const tbm = new TokenBudgetManager({ dataDir: dir, tier: "unlimited" });
    await tbm.load();
    await tbm.recordUsage(999999, "glm-5.3", "direct");
    const relay = makeRelay(tbm);
    const result = await relay.callAIWithTools(...CALL_ARGS);
    expect(result.response).toBe("tool-loop-ok");
    expect(result.budgetBlocked).toBeUndefined();
    expect(fetchCalls).toBe(1);
  });
});
