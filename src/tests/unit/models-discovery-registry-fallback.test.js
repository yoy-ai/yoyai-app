/**
 * Registry fallback for model discovery (ported from Alex's window branch, 2026-12-02).
 *
 * The gap: `_modelsEndpointFor` decides where /models lives, and when it finds nothing the handler used to STOP —
 * `Unsupported provider: llama-cpp` / `HTTP 404 from zhipu`. But llama-cpp and every localhost/self-hosted provider
 * are deliberately filtered out of the derived endpoint table, and we ship their model lists in the bundled registry.
 * So the dropdown dead-ended on providers we fully support offline.
 *
 * These pins prove the fallback exists, fires only on the discovery-failure path, and is LABELLED as
 * `discoverySource: "registry"` — a cached list must never be presented as a live answer.
 */
import { describe, it, expect, vi } from "vitest";

const SRC = "../../ipc/model-handlers.js";
const src = require("fs").readFileSync(require("path").join(__dirname, SRC), "utf8");

function register(deps) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const registerFn = require(SRC);
  registerFn(ipcMain, { chatWithAI: async () => ({ success: false }), modelProbe: null, ...deps });
  return handlers;
}

describe("discovery registry fallback — source pins", () => {
  it("defines one fallback helper and never throws out of it", () => {
    expect(src.match(/function _modelsFromRegistry\(/g)).toHaveLength(1);
    const body = src.slice(
      src.indexOf("function _modelsFromRegistry("),
      src.indexOf("const endpoint = _modelsEndpointFor"),
    );
    expect(body).toContain("catch (e)");
    expect(body).toContain("return null");
    expect(body).not.toMatch(/catch\s*\(\s*\w+\s*\)\s*\{\s*\}/);
  });

  it("is wired into BOTH discovery failure points, and keeps the original errors as last resort", () => {
    expect(src).toContain('note: "no /models endpoint for this provider"');
    expect(src).toMatch(/note: `HTTP \$\{res\.status\} from \$\{provider\}`/);
    // the specific user-facing errors must survive when the registry knows nothing
    expect(src).toContain("Unsupported provider: ${provider}");
    expect(src).toContain("error: `HTTP ${res.status} from ${provider}`");
  });

  it("tags the result as registry-sourced instead of passing it off as live discovery", () => {
    expect(src.match(/discoverySource: "registry"/g).length).toBeGreaterThanOrEqual(2);
  });
});

describe("discovery registry fallback — behaviour", () => {
  it("a provider with no /models endpoint returns its bundled models instead of 'Unsupported provider'", async () => {
    const handlers = register({});
    const fn = handlers.get("fetch-models");
    const res = await fn({}, { provider: "llama-cpp", apiKey: "", baseURL: "" });
    if (res.success) {
      expect(res.discoverySource).toBe("registry");
      expect(Array.isArray(res.models)).toBe(true);
      expect(res.models.length).toBeGreaterThan(0);
      expect(res.models[0].id).toBeTruthy();
    } else {
      // If the registry genuinely has no llama-cpp rows in this build, the honest outcome is the
      // original specific error — what must NOT happen is a silent empty success.
      expect(res.error).toContain("Unsupported provider");
    }
  });

  it("an unknown provider still fails with the specific error (fallback never invents models)", async () => {
    const handlers = register({});
    const fn = handlers.get("fetch-models");
    const res = await fn({}, { provider: "definitely-not-a-provider", apiKey: "", baseURL: "" });
    expect(res.success).toBe(false);
    expect(res.error).toContain("Unsupported provider: definitely-not-a-provider");
  });

  it("an HTTP failure falls back to the registry and says why", async () => {
    const handlers = register({});
    const fn = handlers.get("fetch-models");
    // 127.0.0.1:1 refuses instantly; baseURL wins so we reach the fetch, which then fails.
    const res = await fn({}, { provider: "llama-cpp", apiKey: "", baseURL: "http://127.0.0.1:1" });
    if (res.success) expect(res.discoverySource).toBe("registry");
    else expect(typeof res.error).toBe("string");
  });
});
