/**
 * P24 — Local AI save guard: never trust un-rendered Advanced-tab DOM.
 *
 * Incident (May-9284, 2026-11-19): advSaveLocalSettings() ran while the
 * Advanced tab had never rendered in the session (programmatic save from
 * another tab). The ollama toggle's dataset.on was still its HTML default
 * (absent → treated as off) and the model select was empty, so the save
 * wrote ollamaEnabled:false + activeModel:"qwen2.5:3b" and the apiKeys
 * bridge REMOVED the local provider entry — silently disabling local AI.
 *
 * The fix: if the ollama toggle was never initialized by _advSetToggle
 * (dataset.on absent), keep the persisted config values verbatim.
 *
 * These specs pin BOTH directions:
 *  - un-rendered panel + save → config preserved byte-for-byte, provider entry kept
 *  - rendered panel + toggle-off save → still disables (guard must not block real edits)
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { JSDOM, VirtualConsole } from "jsdom";

const RENDERER = path.join(process.cwd(), "src", "renderer");
const HTML = fs.readFileSync(path.join(RENDERER, "index.html"), "utf8");
const ADV_JS = fs.readFileSync(path.join(RENDERER, "js", "advanced-tab.js"), "utf8");

function advMarkup() {
  const lines = HTML.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes('id="content-advanced"'));
  expect(start, "content-advanced tab container not found").toBeGreaterThan(-1);
  let end = lines.findIndex((l, i) => i > start && l.includes('class="tab-content"'));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

function mount(config) {
  const vc = new VirtualConsole();
  const dom = new JSDOM(`<!doctype html><html><body>${advMarkup()}</body></html>`, {
    runScripts: "dangerously",
    virtualConsole: vc,
  });
  const w = dom.window;
  const state = { config: JSON.parse(JSON.stringify(config || {})) };
  w.YOY = {
    loadConfig: async () => JSON.parse(JSON.stringify(state.config)),
    saveConfig: async (c) => {
      state.config = c;
      return true;
    },
    invoke: async () => null,
  };
  w.showToast = () => {};
  w.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ models: [{ name: "qwen3:8b" }, { name: "qwen2.5:3b" }] }),
  });
  if (!w.AbortSignal || !w.AbortSignal.timeout) w.AbortSignal = { timeout: () => undefined };
  w.eval(ADV_JS);
  return { w, state };
}

const CONFIG_WITH_LOCAL = {
  advanced: {
    localAI: {
      ollamaEnabled: true,
      activeModel: "qwen3:8b",
      role: "primary",
      customEndpoint: { enabled: false, url: "http://x:1234/v1", model: "big", key: "k1" },
    },
  },
  apiKeys: [{ provider: "deepseek", model: "deepseek-chat", key: "d1" }],
};

describe("P24 — un-rendered Advanced panel: save must preserve Local AI config", () => {
  it("save with a never-rendered panel keeps localAI verbatim (no silent disable)", async () => {
    const { w, state } = mount(CONFIG_WITH_LOCAL);
    // Panel never loaded: no loadAdvancedSettings() call — dataset.on never set.
    await w.advSaveLocalSettings();
    const la = state.config.advanced.localAI;
    expect(la.ollamaEnabled).toBe(true); // was silently false pre-fix
    expect(la.activeModel).toBe("qwen3:8b"); // was reset to qwen2.5:3b pre-fix
    expect(la.customEndpoint.url).toBe("http://x:1234/v1");
    expect(la.customEndpoint.model).toBe("big");
    expect(la.customEndpoint.key).toBe("k1");
  });

  it("un-rendered save keeps the ollama apiKeys bridge entry (no silent provider removal)", async () => {
    const { w, state } = mount(CONFIG_WITH_LOCAL);
    await w.advSaveLocalSettings();
    const ollama = (state.config.apiKeys || []).find((k) => k.provider === "ollama");
    expect(ollama).toBeTruthy(); // pre-fix: bridge removed it because it read enabled=false
    expect(ollama.model).toBe("qwen3:8b");
  });

  it("rendered panel still saves real user edits (guard does not block deliberate toggling)", async () => {
    const { w, state } = mount(CONFIG_WITH_LOCAL);
    await w.loadAdvancedSettings(); // renders panel: initializes dataset.on from config
    const t = w.document.getElementById("adv-ollama-toggle");
    expect(t.dataset.on).toBe("true"); // rendered state mirrors config
    w.advToggleOllama(t); // user toggles OFF — deliberate action
    await new Promise((r) => setTimeout(r, 30));
    expect(state.config.advanced.localAI.ollamaEnabled).toBe(false);
    expect((state.config.apiKeys || []).some((k) => k.provider === "ollama")).toBe(false);
  });
});
