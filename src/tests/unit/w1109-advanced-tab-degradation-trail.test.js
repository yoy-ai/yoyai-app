/**
 * W1109 — Advanced tab degradation trail pins.
 *
 * Ten catch blocks in advanced-tab.js used to swallow their cause and then
 * render a verdict they could not support. The worst one: the Health Check
 * Ollama probe printed "Not running. Start the Ollama app or install it here"
 * for EVERY failure — a blocked fetch, a timeout, a booting app and a missing
 * install were indistinguishable, so an installed user was told to install.
 *
 * These pins guard the three things that are easy to break silently:
 *   1. each catch actually reports (the silent-catch audit stays at 0 here),
 *   2. the report is bounded — a 5s status poll must not flood the console,
 *   3. the Health Check line no longer claims to know why the probe failed.
 */
import { describe, it, expect, vi } from "vitest";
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

function mount() {
  const warns = [];
  const vc = new VirtualConsole();
  vc.on("warn", (...a) => warns.push(a.join(" ")));
  const dom = new JSDOM(`<!doctype html><html><body>${advMarkup()}</body></html>`, {
    runScripts: "dangerously",
    virtualConsole: vc,
  });
  const w = dom.window;
  w.YOY = {
    loadConfig: async () => ({ advanced: { localAI: { ollamaEnabled: true } } }),
    getVersion: async () => ({ version: "2.6.3" }),
    getWorkspaceStats: async () => ({ memories: 1 }),
    saveConfig: async () => true,
  };
  w.showToast = () => {};
  // Every probe fails the same way a blocked/offline Ollama does.
  w.fetch = async () => {
    throw new Error("Failed to fetch http://localhost:11434/api/tags at /Users/someone/secret");
  };
  if (!w.AbortSignal || !w.AbortSignal.timeout) w.AbortSignal = { timeout: () => undefined };
  w.console = { ...w.console, warn: (...a) => warns.push(a.join(" ")) };

  w.eval(ADV_JS);
  return { dom, w, warns };
}

describe("W1109 — advanced-tab degradation trail", () => {
  it("every one of the ten catches carries a trail code", () => {
    for (const code of [
      "ollama_status",
      "ollama_pull",
      "endpoint_probe",
      "model_label",
      "app_version_alt",
      "health_memory",
      "health_ollama",
      "key_test",
      "health_keys",
      "token_usage",
    ]) {
      expect(ADV_JS, `missing trail code ${code}`).toContain(`_advTrailOnce("${code}", e)`);
    }
  });

  it("the trail never prints err.message (it can carry absolute paths / endpoint keys)", () => {
    const helper = ADV_JS.slice(ADV_JS.indexOf("function _advTrailOnce"), ADV_JS.indexOf("// ── Ollama"));
    expect(helper).not.toContain("err.message");
    expect(helper).toContain("err.code || err.name");
  });

  it("a repeated probe failure warns ONCE, not once per poll tick", async () => {
    const { w, warns } = mount();
    await w.advRefreshOllamaStatus();
    await w.advRefreshOllamaStatus();
    await w.advRefreshOllamaStatus();
    const mine = warns.filter((l) => l.includes("[Advanced] ollama_status"));
    expect(mine.length, `expected exactly 1 trail line, got: ${JSON.stringify(mine)}`).toBe(1);
    // The badge verdict is unchanged — this fix adds a trail, it does not move UI.
    expect(w.document.getElementById("adv-ollama-status-badge").textContent).toContain("Not running");
  });

  it("the trail line itself carries no path or endpoint from the error", async () => {
    const { w, warns } = mount();
    await w.advRefreshOllamaStatus();
    const line = warns.find((l) => l.includes("[Advanced] ollama_status")) || "";
    expect(line).not.toContain("/Users/");
    expect(line).not.toContain("secret");
  });

  it("bounded: at most 8 distinct trail codes per session", () => {
    const { w } = mount();
    let printed = 0;
    for (let i = 0; i < 20; i += 1) {
      if (w._advTrailOnce(`code_${i}`, new Error("x"))) printed += 1;
    }
    expect(printed).toBe(8);
    // Already-seen codes stay silent even before the cap is reached.
    expect(w._advTrailOnce("code_0", new Error("x"))).toBeNull();
  });

  it("Health Check no longer claims the user has not installed Ollama", async () => {
    const { w } = mount();
    const toggle = w.document.getElementById("adv-ollama-toggle");
    if (toggle) toggle.dataset.on = "true";
    await w.advRunHealthCheck();
    const html = w.document.getElementById("adv-diagnostics-result")?.innerHTML || "";
    expect(html).toContain("Could not reach localhost:11434 (probe failed)");
    // The old lie: installed user told to go install.
    expect(html).not.toContain("Not running. Start the Ollama app");
  });
});
