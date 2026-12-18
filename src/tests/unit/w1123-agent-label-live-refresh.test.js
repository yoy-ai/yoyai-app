import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";

// W1123 — header agent-name tag must follow a settings save WITHOUT a restart.
//
// DEFECT THIS PINS (confirmed live 2026-11-23 on instance :9260, rows A1 + A2):
//   saveConfig() -> {success:true}; renderer getConfig() -> new aiName;
//   disk config.json -> new aiName; header lamp -> STILL THE OLD NAME at +1200ms.
//
// SECOND DEFECT, found by re-probing the first fix live (11:47):
//   the fix wrapped window.YOY.savePersonality/saveConfig. window.YOY comes from
//   contextBridge and is FROZEN — Object.isFrozen===true, the property is
//   writable:false/configurable:false, defineProperty throws "not extensible".
//   The assignment therefore failed silently and the fix was a NO-OP in the app,
//   while the earlier version of this test stayed green on a plain mutable object.
//   So the fixture now freezes the bridge: an implementation that needs to mutate
//   the bridge cannot pass here, and the live path is the main→renderer
//   `config-saved` broadcast calling window.YOYBrand.refreshAgentLabel().
//
// App-level per TESTING-DOCTRINE-2026-11-23: it asserts DOM VALUES, never model prose.
const REPO = resolve(__dirname, "..", "..", "..");
const BRAND_SRC = readFileSync(resolve(REPO, "src/renderer/js/brand-runtime.js"), "utf8");

function bootRenderer(initialAiName = "David") {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <span class="logo-wordmark-yoy">YOY</span>
       <span class="logo-wordmark-sub">AI AGENT</span>
       <div class="header-right"><span id="model-chip">glm-5.3</span></div>
     </body></html>`,
    { runScripts: "outside-only", url: "https://yoy.local/" },
  );
  const cfg = { personality: { aiName: initialAiName, userCallMe: "" } };
  const bridge = {
    getBrand: async () => ({ success: true, brand: { region: "global", name: "YOY", productEn: "AI Agent" } }),
    getBuildConfig: async () => ({ agentName: cfg.personality.aiName }),
    getConfig: async () => JSON.parse(JSON.stringify(cfg)),
    savePersonality: async (p) => {
      cfg.personality = { ...cfg.personality, ...p };
      return { success: true };
    },
    saveConfig: async (c) => {
      cfg.personality = { ...cfg.personality, ...(c.personality || {}) };
      return { success: true };
    },
  };
  // Production parity: contextBridge objects are frozen.
  Object.freeze(bridge);
  dom.window.YOY = bridge;
  // Stand-in for the main→renderer broadcast in index-inline-stream-watchdog.js:
  // a settings save fires config-saved, which re-reads build config and re-renders.
  dom.window.__fireConfigSaved = async () => {
    dom.window.YOYBrand.refreshAgentLabel();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };
  dom.window.eval(BRAND_SRC);
  return { dom, cfg, bridge };
}

const lamp = (dom) => dom.window.document.getElementById("agent-name-lamp");
const flush = () => new Promise((r) => setTimeout(r, 0));

// RE-ANCHOR 2026-12-10 A6 harness-fleet-instance-name (PR #5065, hugo/fix-fleet-instance-window-title).
// src/renderer/js/brand-runtime.js changed: a new applyInstanceTitle(cfg) was added and is called
// first inside applyAgentLabel()'s existing getBuildConfig().then(cfg). This guard pins the header
// agent-name lamp (the DOM value of #agent-name-lamp after a settings save) — that path is
// untouched: applyAgentLabel still computes `name` from cfg.agentName, purges stale labels, and
// inserts the lamp into .header-right exactly as before. applyInstanceTitle only writes
// document.title and never reads or writes the lamp, so no assertion or fixture here changes.
// Verified in the same change: this file 1/1 and the 3 other guards pinning brand-runtime.js
// (130/130 across 4 files). Comment only — no assertion added, removed or edited.
describe("W1123 header agent-name tag follows settings saves without a restart", () => {
  let ctx;
  beforeEach(async () => {
    ctx = bootRenderer("David");
    await flush();
    await flush();
  });

  it("renders the boot name as a tag in header-right", () => {
    expect(lamp(ctx.dom)).not.toBeNull();
    expect(lamp(ctx.dom).textContent).toBe("David");
  });

  it("the window.YOY bridge is frozen, so the label must not depend on mutating it", () => {
    expect(Object.isFrozen(ctx.bridge)).toBe(true);
    expect(ctx.bridge.savePersonality.__agentLabelWrapped).toBeUndefined();
  });

  it("a personality save + config-saved broadcast re-renders the tag with no reload", async () => {
    await ctx.bridge.savePersonality({ aiName: "DavidIPCTest" });
    await ctx.dom.window.__fireConfigSaved();
    expect(lamp(ctx.dom).textContent).toBe("DavidIPCTest");
  });

  it("the saveConfig lane is covered by the same broadcast refresh", async () => {
    await ctx.bridge.saveConfig({ personality: { aiName: "ConfigPathTest" } });
    await ctx.dom.window.__fireConfigSaved();
    expect(lamp(ctx.dom).textContent).toBe("ConfigPathTest");
  });

  it("renaming back to YOY removes the stale tag entirely", async () => {
    await ctx.bridge.savePersonality({ aiName: "YOY" });
    await ctx.dom.window.__fireConfigSaved();
    expect(lamp(ctx.dom)).toBeNull();
  });

  it("exposes refreshAgentLabel for lanes that mutate config out-of-band", () => {
    expect(typeof ctx.dom.window.YOYBrand.refreshAgentLabel).toBe("function");
  });
});
