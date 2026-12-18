// local-lane-model-guard.test.js — the local lane must never ask for a model that is not installed.
//
// WHY (Charles, 2026-11-23 00:15, ported from window-sandbox 61cdf9c88): the local lane asked Ollama for
// `llama3.3:70b` — an id that exists only in the renderer's hardcoded catalogue, not on the machine. Every local turn
// 404'd, the failover list drained to empty, and the caller got `success:true, response:""` — an empty "success" card.
//
// These cases pin the resolver's ordering rules, including the one that actually bit: a PARTIAL tag (`qwen2.5:3b`) on a
// box that has `qwen2.5:3b-16k` must resolve instead of 404. Nothing here touches the network: fetch is a stub.

import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const resolver = require("../../ai/ollama-model-resolver.js");

function stubFetch(models) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/api/tags")) {
      return { ok: true, json: async () => ({ models: models.map((m) => ({ name: m })) }) };
    }
    return { ok: false, json: async () => ({}) };
  };
  impl.calls = calls;
  return impl;
}

describe("ollama model resolver", () => {
  beforeEach(() => resolver._resetCacheForTests?.());

  it("keeps an exact match untouched", async () => {
    const f = stubFetch(["llama3.1:8b", "qwen2.5:3b-16k"]);
    const r = await resolver.resolveOllamaModel("llama3.1:8b", { fetchImpl: f, baseUrl: "http://t1" });
    expect(r.model).toBe("llama3.1:8b");
  });

  it("resolves a partial tag to the installed variant instead of 404ing", async () => {
    // the exact failure: box has qwen2.5:3b-16k, catalogue asks for qwen2.5:3b
    const f = stubFetch(["qwen2.5:3b-16k", "llama3.1:8b"]);
    const r = await resolver.resolveOllamaModel("qwen2.5:3b", { fetchImpl: f, baseUrl: "http://t2" });
    expect(r.model).toBe("qwen2.5:3b-16k");
  });

  it("never picks an embedding-only model for chat", async () => {
    const f = stubFetch(["nomic-embed-text:latest", "mxbai-embed-large", "llama3.1:8b"]);
    const r = await resolver.resolveOllamaModel("llama3.3:70b", { fetchImpl: f, baseUrl: "http://t3" });
    expect(r.model).toBe("llama3.1:8b");
    expect(r.model).not.toMatch(/embed|mxbai/);
  });

  it("prefers the caller's configured model when the request cannot be matched", async () => {
    const f = stubFetch(["llama3.1:8b", "qwen2.5:3b-16k"]);
    const r = await resolver.resolveOllamaModel("totally-unknown:1b", {
      fetchImpl: f,
      baseUrl: "http://t4",
      preferred: "qwen2.5:3b-16k",
    });
    expect(r.model).toBe("qwen2.5:3b-16k");
  });

  it("returns a report instead of throwing when nothing is installed", async () => {
    const f = stubFetch([]);
    const r = await resolver.resolveOllamaModel("llama3.3:70b", { fetchImpl: f, baseUrl: "http://t5" });
    expect(r).toBeTruthy();
    expect(r.available).toEqual([]);
    // whatever it returns, it must be an explicit answer the engine can log, not an exception
    expect(typeof r.model === "string" || r.model === null).toBe(true);
  });
});
