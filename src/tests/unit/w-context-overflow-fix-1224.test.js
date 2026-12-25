"use strict";
/**
 * w-context-overflow-fix-1224 — root-cause fixes for the "agent stops mid-task"
 * class (Boss 2026-12-24). Evidence (Brian main.log):
 *   [PromptBudget] dropped 509 … to fit budget 1,441,792 chars (window 1,048,576 tok)
 *   provider-call deepseek-flash promptChars=1,563,430
 *   Stream error: maximum context length is 1048576 tokens. You requested 1,229,271
 *                 tokens (835,655 in the messages, 393,616 in the completion)
 *   [ErrorTaxonomy] user-visible internal error (raw): context_length_exceeded
 *
 * Fixes pinned here:
 *  1. prompt-budget budgets in TOKENS with the CJK-aware estimator (was chars × 2.5)
 *  2. the protected tail is capped (newest always kept; the rest only while they fit)
 *  3. output-cap-clamp estimates with the same estimator + counts tool schemas +
 *     caps to 1024 when the input alone fills the window (was flat chars/4, no clamp)
 *  4. context_length_exceeded has its own taxonomy class + a plain user line
 *  5. OpenAI credit_balance_exhausted is parked like any terminal quota key
 */
const { applyPromptBudget, SAFETY_RATIO, TAIL_BUDGET_RATIO } = require("../../runtime/sdk/prompt-budget");
const { clampOutputCap } = require("../../runtime/sdk/output-cap-clamp");
const { classifyError, CLASSES, renderForUser } = require("../../runtime/sdk/error-taxonomy");
const U = require("../../runtime/sdk/user-facing-failure");

const zh = (n) => "中".repeat(n);

describe("1. prompt-budget is token-based (CJK-aware)", () => {
  it("a 1.56M-char zh-heavy history is trimmed to the token budget", () => {
    // Build 830 messages of ~1880 zh chars ≈ 1.56M chars ≈ 835k tokens (the live case).
    const msgs = Array.from({ length: 830 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: zh(1880) }));
    const r = applyPromptBudget(msgs, { windowTokens: 1_048_576, logger: null });
    expect(r.budgetTokens).toBe(Math.floor(1_048_576 * SAFETY_RATIO));
    expect(r.totalTokens).toBeGreaterThan(700_000); // real token count, not chars/4
    expect(r.dropped).toBeGreaterThan(0);
    const keptTokens = r.messages.reduce(
      (n, m) => n + require("../../runtime/sdk/script-weights").estimateTextTokens(JSON.stringify(m)),
      0,
    );
    expect(keptTokens).toBeLessThanOrEqual(r.budgetTokens);
  });

  it("the same content as Latin fits more — the estimator is script-aware", () => {
    const msgs = Array.from({ length: 830 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: zh(1880) }));
    const latin = Array.from({ length: 830 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: "x".repeat(1880),
    }));
    const rz = applyPromptBudget(msgs, { windowTokens: 1_048_576 });
    const rl = applyPromptBudget(latin, { windowTokens: 1_048_576 });
    expect(rz.totalTokens).toBeGreaterThan(rl.totalTokens * 3);
  });
});

describe("2. protected tail is capped", () => {
  it("newest always survives; other tail messages only while they fit the tail cap", () => {
    const msgs = [
      { role: "user", content: "old" },
      { role: "assistant", content: zh(3000) },
      { role: "user", content: zh(200_000) }, // newest — alone exceeds budget
    ];
    const r = applyPromptBudget(msgs, { windowTokens: 20_000, keepTail: 3 });
    expect(r.messages[r.messages.length - 1].content.length).toBe(200_000);
    expect(r.messages).toHaveLength(1); // the older tail messages could not ride along
    expect(TAIL_BUDGET_RATIO).toBeLessThan(1);
  });
});

describe("3. output-cap-clamp uses the CJK estimator + tools + hard floor", () => {
  const logger = { warn() {}, debug() {} };
  const bigZhMessages = [{ role: "user", content: zh(800_000) }]; // ≈ 727k tokens

  it("clamps a 393,216 output request down to the real headroom", () => {
    const out = clampOutputCap({
      _outCap: 393_216,
      contextWindow: 1_048_576,
      effectiveSystemPrompt: "sys",
      allMessages: bigZhMessages,
      tools: {},
      logger,
    });
    expect(out).toBeLessThan(393_216);
    expect(out).toBeGreaterThan(50_000);
  });

  it("counts the tool schemas (75 tools is real input)", () => {
    const tools = {};
    for (let i = 0; i < 75; i++) {
      tools["tool_" + i] = {
        description: "d".repeat(400),
        inputSchema: { type: "object", properties: { a: { type: "string" } } },
      };
    }
    const a = clampOutputCap({
      _outCap: 393_216,
      contextWindow: 1_048_576,
      effectiveSystemPrompt: "s",
      allMessages: bigZhMessages,
      tools: {},
      logger,
    });
    const b = clampOutputCap({
      _outCap: 393_216,
      contextWindow: 1_048_576,
      effectiveSystemPrompt: "s",
      allMessages: bigZhMessages,
      tools,
      logger,
    });
    expect(b).toBeLessThan(a);
  });

  it("input alone filling the window → 1024 (never a guaranteed-400 request)", () => {
    const out = clampOutputCap({
      _outCap: 393_216,
      contextWindow: 1_048_576,
      effectiveSystemPrompt: "s",
      allMessages: [{ role: "user", content: zh(1_500_000) }], // ≈ 1.36M tokens
      tools: {},
      logger,
    });
    expect(out).toBe(1024);
  });
});

describe("4. context overflow has its own class + plain user line", () => {
  it("classifies the DeepSeek 400 as CONTEXT, not INTERNAL", () => {
    const raw =
      "context_length_exceeded: This model's maximum context length is 1048576 tokens. However, you requested 1229271 tokens (835655 in the messages, 393616 in the completion).";
    expect(classifyError(raw)).toBe(CLASSES.CONTEXT);
    expect(classifyError("prompt is too long: 250000 tokens > 200000 maximum")).toBe(CLASSES.CONTEXT);
  });

  it("renders the dedicated line, never the internal fallback", () => {
    expect(renderForUser(CLASSES.CONTEXT)).toBe(U.TOO_LONG);
    expect(U.TOO_LONG).not.toBe(U.INCOMPLETE);
    expect(U.leaksDiagnostic(U.TOO_LONG)).toBe(false);
  });
});

describe("5. credit_balance_exhausted parks the key like a terminal quota", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "..", "src/runtime/sdk/agent-helpers.js"), "utf8");
  it("the terminal-quota matcher includes the OpenAI wording", () => {
    const i = src.indexOf("isTerminalQuota =\n");
    const j = src.indexOf("insufficient.?(balance|quota)");
    expect(j).toBeGreaterThan(0);
    const block = src.slice(j - 100, j + 500);
    expect(block).toMatch(/credit_balance_exhausted/);
    expect(block).toMatch(/no credits remaining/);
    expect(block).toMatch(/insufficient_quota/);
  });
});
