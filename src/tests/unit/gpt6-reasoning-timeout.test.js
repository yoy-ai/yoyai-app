// gpt6-reasoning-timeout.test.js — regression tests for the 2026-10-09
// GPT-6 tool-call stall fix (engine.js deep-reasoning timeout + reasoning_effort)
import { describe, it, expect } from "vitest";
import {
  isDeepReasoningModel,
  resolveProviderTimeout,
  buildReasoningParams,
  DEEP_REASONING_TIMEOUT_MS,
} from "../../ai/engine.js";

describe("isDeepReasoningModel", () => {
  it("detects GPT-5/6 family", () => {
    expect(isDeepReasoningModel("gpt-6")).toBe(true);
    expect(isDeepReasoningModel("gpt-6-astra")).toBe(true);
    expect(isDeepReasoningModel("GPT-6-EXTRA")).toBe(true);
    expect(isDeepReasoningModel("gpt-5.6")).toBe(true);
  });
  it("detects o-series and R1/thinking variants", () => {
    expect(isDeepReasoningModel("o1")).toBe(true);
    expect(isDeepReasoningModel("o3-mini")).toBe(true);
    expect(isDeepReasoningModel("o4-pro")).toBe(true);
    expect(isDeepReasoningModel("deepseek-reasoner")).toBe(true);
    expect(isDeepReasoningModel("glm-5.3-thinking")).toBe(true);
  });
  it("does NOT flag fast models (the ones that were always fine)", () => {
    expect(isDeepReasoningModel("gpt-4o-mini")).toBe(false);
    expect(isDeepReasoningModel("glm-5.3")).toBe(false);
    expect(isDeepReasoningModel("glm-5.3-flash")).toBe(false);
    expect(isDeepReasoningModel("deepseek-chat")).toBe(false);
    expect(isDeepReasoningModel("claude-sonnet-4-20250514")).toBe(false);
    expect(isDeepReasoningModel("")).toBe(false);
    expect(isDeepReasoningModel(null)).toBe(false);
    expect(isDeepReasoningModel(undefined)).toBe(false);
  });
});

describe("resolveProviderTimeout", () => {
  it("raises the 60s default to 300s for deep-reasoning models (the P0 fix)", () => {
    expect(resolveProviderTimeout("gpt-6-astra", 60000)).toBe(DEEP_REASONING_TIMEOUT_MS);
    expect(DEEP_REASONING_TIMEOUT_MS).toBe(300000);
  });
  it("leaves non-reasoning models untouched — zero behaviour change for GLM/DeepSeek", () => {
    expect(resolveProviderTimeout("glm-5.3", 60000)).toBe(60000);
    expect(resolveProviderTimeout("deepseek-chat", 60000)).toBe(60000);
  });
  it("never lowers an explicitly larger timeout", () => {
    expect(resolveProviderTimeout("gpt-6", 600000)).toBe(600000);
  });
  it("handles undefined timeout safely", () => {
    expect(resolveProviderTimeout("gpt-6", undefined)).toBe(DEEP_REASONING_TIMEOUT_MS);
    expect(resolveProviderTimeout("glm-5.3", undefined)).toBe(undefined);
  });
});

describe("buildReasoningParams", () => {
  it("adds reasoning_effort=medium for openai reasoning models on tool turns (the P1 fix)", () => {
    expect(buildReasoningParams("openai", "gpt-6-astra", 5)).toEqual({ reasoning_effort: "medium" });
    expect(buildReasoningParams("openai", "o3", 1)).toEqual({ reasoning_effort: "medium" });
  });
  it("sends NOTHING when there are no tools (analysis chats keep full depth)", () => {
    expect(buildReasoningParams("openai", "gpt-6-astra", 0)).toEqual({});
  });
  it("sends NOTHING for non-openai providers — zai/deepseek endpoints must not 400 on unknown params", () => {
    expect(buildReasoningParams("zai-coding", "glm-5.3-thinking", 5)).toEqual({});
    expect(buildReasoningParams("deepseek", "deepseek-reasoner", 5)).toEqual({});
  });
  it("sends NOTHING for non-reasoning openai models", () => {
    expect(buildReasoningParams("openai", "gpt-4o-mini", 5)).toEqual({});
  });
});
