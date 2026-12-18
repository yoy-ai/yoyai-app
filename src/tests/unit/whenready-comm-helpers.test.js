/**
 * AME C181 — unit tests for src/main/whenready-comm-helpers.js (created C180).
 * resolveAiCredentials: pure function, branch coverage for preferred
 * provider/model selection + apiKeys fallbacks.
 * localAiFallback: MLX fast path via injected ctx; Ollama path via DOUBLE mock —
 * vi.mock for the vite module graph + native require.cache pre-seed (helper uses
 * a lazy require() inside the function which bypasses vitest registry — belt
 * and braces, both point at the same hoisted stub). No real network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { resolveAiCredentials, localAiFallback } from "../../main/whenready-comm-helpers";

// One shared stub for both mock layers (hoisted so vi.mock factory can use it)
const h = vi.hoisted(() => {
  const calls = [];
  class OllamaBridge {
    constructor(opts) {
      this.opts = opts;
      calls.push(["ctor", opts]);
    }
    async isAvailable() {
      return { available: true };
    }
    async chat(messages, model, opts) {
      calls.push(["chat", messages, model, opts]);
      return { content: "ollama-ok" };
    }
  }
  return { calls, OllamaBridge };
});

vi.mock("../../runtime/ollama-bridge", () => ({ OllamaBridge: h.OllamaBridge }));

// Native require cache pre-seed (lazy require() inside localAiFallback)
const nativeReq = createRequire(import.meta.url);
const bridgePath = nativeReq.resolve("../../runtime/ollama-bridge");
nativeReq.cache[bridgePath] = {
  id: bridgePath,
  filename: bridgePath,
  loaded: true,
  exports: { OllamaBridge: h.OllamaBridge },
};

describe("resolveAiCredentials (pure)", () => {
  it("throws on null/undefined config (documented contract: caller passes config object)", () => {
    expect(() => resolveAiCredentials(undefined, "openai", "m")).toThrow();
    expect(() => resolveAiCredentials(null, "openai", "m")).toThrow();
  });

  it("returns all-null entry shape when config.apiKeys is missing/not an array", () => {
    for (const cfg of [{}, { apiKeys: null }, { apiKeys: "nope" }]) {
      const r = resolveAiCredentials(cfg, "openai", "gpt-4o-mini");
      expect(r.primaryApiEntry).toBeNull();
      expect(r.apiEntry).toBeNull();
      expect(r.apiKey).toBeNull();
      expect(r.resolvedProvider).toBe("openai"); // wanted preference survives
      expect(r.resolvedModel).toBe("gpt-4o-mini");
    }
  });

  it("picks the first full entry (key+provider+model) as primary", () => {
    const apiKeys = [
      { key: "K1", provider: "openai", model: "gpt-4o-mini" },
      { key: "K2", provider: "anthropic", model: "claude-3" },
    ];
    const r = resolveAiCredentials({ apiKeys }, null, null);
    expect(r.primaryApiEntry.key).toBe("K1");
    expect(r.preferredProvider).toBe("openai");
    expect(r.preferredModel).toBe("gpt-4o-mini");
    expect(r.apiKey).toBe("K1");
    expect(r.resolvedProvider).toBe("openai");
    expect(r.resolvedModel).toBe("gpt-4o-mini");
  });

  it("primary prefers the first FULL entry even when a key-only entry comes earlier", () => {
    const apiKeys = [{ key: "KX" }, { key: "KY", provider: "openai", model: "gpt-4o-mini" }];
    const r = resolveAiCredentials({ apiKeys }, null, null);
    expect(r.primaryApiEntry.key).toBe("KY"); // full-entry find wins over key-only find
    expect(r.apiKey).toBe("KY");
    expect(r.resolvedModel).toBe("gpt-4o-mini");
  });

  it("key-only fallback engages only when NO full entry exists anywhere", () => {
    const apiKeys = [{ key: "KX" }, { key: "KZ" }];
    const r = resolveAiCredentials({ apiKeys }, null, null);
    expect(r.primaryApiEntry.key).toBe("KX");
    expect(r.apiEntry.key).toBe("KX");
    expect(r.resolvedModel).toBeNull();
  });

  it("honours wantedProvider: selects that provider entry", () => {
    const apiKeys = [
      { key: "K1", provider: "openai", model: "gpt-4o-mini" },
      { key: "K2", provider: "anthropic", model: "claude-3" },
    ];
    const r = resolveAiCredentials({ apiKeys }, "anthropic", null);
    expect(r.preferredProvider).toBe("anthropic");
    expect(r.apiKey).toBe("K2");
    expect(r.resolvedProvider).toBe("anthropic");
    // wantedModel null → primary(openai) model preferred → survives to resolved
    expect(r.preferredModel).toBe("gpt-4o-mini");
    expect(r.resolvedModel).toBe("gpt-4o-mini");
  });

  it("wantedProvider with no matching entry: apiKey null, provider preference survives", () => {
    const apiKeys = [{ key: "K1", provider: "openai", model: "gpt-4o-mini" }];
    const r = resolveAiCredentials({ apiKeys }, "mistral", null);
    // Array.prototype.find returns undefined (not null) — loose-null documents the no-match contract
    expect(r.apiEntry == null).toBe(true);
    expect(r.apiKey).toBeNull();
    expect(r.resolvedProvider).toBe("mistral"); // preferredProvider kept
  });

  it("wantedModel overrides every other model source", () => {
    const apiKeys = [{ key: "K1", provider: "openai", model: "gpt-4o-mini" }];
    const r = resolveAiCredentials({ apiKeys }, "openai", "gpt-4.1-nano");
    expect(r.resolvedModel).toBe("gpt-4.1-nano");
  });

  it("resolvedModel falls back to entry model when preference empty", () => {
    const apiKeys = [{ key: "K1", provider: "openai" }]; // no full entry → preferredModel null
    const r = resolveAiCredentials({ apiKeys }, null, null);
    expect(r.resolvedModel).toBeNull(); // entry has no model either
  });
});

describe("localAiFallback (ctx-injected)", () => {
  let logs;
  beforeEach(() => {
    logs = [];
    h.calls.length = 0; // reset shared stub call log
    vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const makeMlxCtx = (available, content) => ({
    IS_APPLE_SILICON: true,
    mlxBridge: {
      isAvailable: vi.fn().mockResolvedValue({ available }),
      chat: vi.fn().mockResolvedValue(content ? { content } : {}),
    },
  });

  it("MLX fast path answers on Apple Silicon (tag=null legacy log string)", async () => {
    const ctx = makeMlxCtx(true, "mlx says hi");
    const out = await localAiFallback(ctx, "hello", "be brief", null);
    expect(out).toBe("mlx says hi");
    expect(ctx.mlxBridge.chat).toHaveBeenCalledWith([
      { role: "system", content: "be brief" },
      { role: "user", content: "hello" },
    ]);
    expect(logs.some((l) => l.includes("[LocalAI] MLX responded (Apple Silicon fast path)"))).toBe(true);
  });

  it("MLX router tag keeps verbatim log variant", async () => {
    const ctx = makeMlxCtx(true, "mlx router");
    const out = await localAiFallback(ctx, "q", null, "router");
    expect(out).toBe("mlx router");
    expect(logs.some((l) => l.includes("[LocalAI] MLX responded (router — Apple Silicon fast path)"))).toBe(true);
  });

  it("MLX throw → falls through to Ollama (stubbed) and answers", async () => {
    const ctx = {
      IS_APPLE_SILICON: true,
      mlxBridge: {
        isAvailable: vi.fn().mockRejectedValue(new Error("mlx down")),
        chat: vi.fn(),
      },
    };
    const out = await localAiFallback(ctx, "hello", null, null);
    expect(out).toBe("ollama-ok");
    expect(logs.some((l) => l.includes("MLX fallback failed: mlx down"))).toBe(true);
    expect(logs.some((l) => l.includes("[LocalAI] Ollama responded"))).toBe(true);
  });

  it("__YOY_THINK__ prefix: strips it, sets think flag, logs thinking mode", async () => {
    const ctx = { IS_APPLE_SILICON: false, mlxBridge: null };
    const out = await localAiFallback(ctx, "__YOY_THINK__ deep question", null, "router");
    expect(out).toBe("ollama-ok");
    const chatCall = h.calls.find((c) => c[0] === "chat");
    expect(chatCall).toBeTruthy();
    expect(chatCall[1][chatCall[1].length - 1].content).toBe("deep question");
    expect(chatCall[2]).toBe("qwen3:1.7b");
    expect(chatCall[3]).toEqual({ think: true });
    expect(logs.some((l) => l.includes("[LocalAI] Ollama responded (router) (thinking mode)"))).toBe(true);
  });

  it("nothing available anywhere → returns null (caller decides shape)", async () => {
    const ctx = { IS_APPLE_SILICON: false, mlxBridge: null };
    // swap the shared stub to unavailable for this test via cache re-seed
    const unavail = {
      OllamaBridge: class {
        constructor() {}
        async isAvailable() {
          return { available: false };
        }
        async chat() {
          return {};
        }
      },
    };
    const saved = nativeReq.cache[bridgePath];
    nativeReq.cache[bridgePath] = { id: bridgePath, filename: bridgePath, loaded: true, exports: unavail };
    try {
      const out = await localAiFallback(ctx, "hello", null, null);
      expect(out).toBeNull();
    } finally {
      nativeReq.cache[bridgePath] = saved; // restore for other tests
    }
  });
});
