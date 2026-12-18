// stream-turn-timeout.test.js — regression tests for the 2026-10-11
// "DeepSeek stops after ~6 lines / ~1-2 min, needs manual continue" fix.
//
// Root cause: AbortSignal.timeout() caps the ENTIRE streamed request, not just
// time-to-first-token. DeepSeek models were not matched by isDeepReasoningModel()
// so they kept the flat 60s cap, which cut long agentic turns mid-stream. GPT-5/6
// got 300s and therefore never showed the symptom.
import { describe, it, expect } from "vitest";
import {
  resolveProviderTimeout,
  isDeepReasoningModel,
  STREAMING_TURN_TIMEOUT_MS,
  DEEP_REASONING_TIMEOUT_MS,
} from "../../ai/engine.js";

describe("streaming turn timeout (DeepSeek mid-task stall fix)", () => {
  it("raises the 60s cap on any STREAMED interactive turn", () => {
    expect(resolveProviderTimeout("deepseek-flash", 60000, { streaming: true })).toBe(
      STREAMING_TURN_TIMEOUT_MS,
    );
    expect(resolveProviderTimeout("deepseek-v4-pro", 60000, { streaming: true })).toBe(
      STREAMING_TURN_TIMEOUT_MS,
    );
    expect(resolveProviderTimeout("glm-5.3", 60000, { streaming: true })).toBe(
      STREAMING_TURN_TIMEOUT_MS,
    );
    expect(resolveProviderTimeout("qwen3-max", 60000, { streaming: true })).toBe(
      STREAMING_TURN_TIMEOUT_MS,
    );
    expect(STREAMING_TURN_TIMEOUT_MS).toBe(300000);
  });

  it("keeps the tight 60s cap for non-streaming single-shot calls (zero behaviour change)", () => {
    expect(resolveProviderTimeout("deepseek-chat", 60000)).toBe(60000);
    expect(resolveProviderTimeout("deepseek-chat", 60000, { streaming: false })).toBe(60000);
    expect(resolveProviderTimeout("glm-5.3", 60000)).toBe(60000);
  });

  it("gives the same ceiling as the GPT-5/6 models that never had the bug", () => {
    const deepseek = resolveProviderTimeout("deepseek-flash", 60000, { streaming: true });
    const gpt = resolveProviderTimeout("gpt-5.3", 60000, { streaming: true });
    expect(deepseek).toBe(gpt);
    expect(gpt).toBe(DEEP_REASONING_TIMEOUT_MS);
  });

  it("never lowers an explicitly larger timeout", () => {
    expect(resolveProviderTimeout("deepseek-flash", 600000, { streaming: true })).toBe(600000);
    expect(resolveProviderTimeout("gpt-6", 600000, { streaming: true })).toBe(600000);
  });

  it("stays safe on undefined / null inputs", () => {
    expect(resolveProviderTimeout("deepseek-flash", undefined, { streaming: true })).toBe(
      STREAMING_TURN_TIMEOUT_MS,
    );
    expect(resolveProviderTimeout(null, undefined)).toBe(undefined);
    expect(resolveProviderTimeout("deepseek-chat", 60000, null)).toBe(60000);
  });

  it("still classifies deepseek fast models as non-reasoning (no reasoning params leak)", () => {
    expect(isDeepReasoningModel("deepseek-flash")).toBe(false);
    expect(isDeepReasoningModel("deepseek-v4-pro")).toBe(false);
    expect(isDeepReasoningModel("deepseek-reasoner")).toBe(true);
  });
});

describe("optional-argument back-compat", () => {
  it("existing 2-arg call sites behave exactly as before", () => {
    expect(resolveProviderTimeout("gpt-6-astra", 60000)).toBe(DEEP_REASONING_TIMEOUT_MS);
    expect(resolveProviderTimeout("glm-5.3-flash", 60000)).toBe(60000);
    expect(resolveProviderTimeout("gpt-6", 600000)).toBe(600000);
  });
});
