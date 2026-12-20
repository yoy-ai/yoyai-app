// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.

describe("Personality/Security save — immediate-apply wiring (2026-09-17 UX audit)", () => {
  const path = require("path");
  const fs = require("fs");
  const root = path.join(__dirname, "..", "..", "..");

  function loadHandlers() {
    const handlers = [];
    const fakeIpc = { handle: (name) => handlers.push(name) };
    const personalityMod = require(path.join(root, "src/ipc/personality-handlers.js"));
    // personality-handlers exports the registrar directly
    personalityMod(fakeIpc, {
      loadConfig: () => ({}),
      saveConfig: () => ({ success: true }),
      chatroomRelay: () => null,
      BrowserWindow: null,
    });
    const { registerSecurityConfigHandlers } = require(path.join(
      root,
      "src/ipc/security-config-handlers.js"
    ));
    registerSecurityConfigHandlers(fakeIpc, {
      loadConfig: () => ({}),
      saveConfig: () => ({ success: true }),
      telemetry: null,
      HQ_CONFIG: {},
      fs,
      path,
      getMemorySystem: () => null,
    });
    return handlers;
  }

  it("registers all critical personality + security IPC handlers", () => {
    const handlers = loadHandlers();
    for (const h of ["save-personality", "load-personality", "save-security", "load-security", "save-api-keys", "save-config"]) {
      expect(handlers).toContain(h);
    }
  });

  it("personality save path flushes the SDK prompt cache (immediate apply)", () => {
    const ph = fs.readFileSync(path.join(root, "src/ipc/personality-handlers.js"), "utf8");
    expect(ph).toContain("_flushSystemPromptCache");
  });

  it("security save path flushes the SDK prompt cache", () => {
    const sh = fs.readFileSync(path.join(root, "src/ipc/security-config-handlers.js"), "utf8");
    expect(sh).toContain("_flushSystemPromptCache");
  });

  it("security save path syncs live relay config (parity with personality save)", () => {
    const sh = fs.readFileSync(path.join(root, "src/ipc/security-config-handlers.js"), "utf8");
    expect(/relay\.config\s*=\s*loadConfig|YOY_GET_RELAY/.test(sh)).toBe(true);
  });

  // [2026-12-12 re-anchor, Grace — PR #5107] security-config-handlers.js touched in this change: the
  // save-security handler now also hands the merged security to the live SDK agent (relay.yar.updateConfig),
  // so granting Desktop Automation / Software Control takes effect without a restart.
  it("security save hands the merged security to the live SDK agent, after the save", () => {
    const sh = fs.readFileSync(path.join(root, "src/ipc/security-config-handlers.js"), "utf8");
    const start = sh.indexOf("function _saveSecurityHandler");
    expect(start).toBeGreaterThan(-1);
    const body = sh.slice(start, start + 6000);
    const iMerge = body.indexOf("config.security = { ...config.security, ...security }");
    const iSave = body.indexOf("saveConfig(config)");
    const iSync = body.indexOf("relay.yar.updateConfig({ security:");
    expect(iMerge).toBeGreaterThan(-1);
    expect(iSave).toBeGreaterThan(iMerge); // the disk write sees the merged security
    expect(iSync).toBeGreaterThan(iSave); // the live agent is told after the save
    // guarded: a relay without an agent must not fail the save
    expect(body).toMatch(/relay\.yar && typeof relay\.yar\.updateConfig === "function"/);
    expect(body).toMatch(/updateConfig\(\{ security: \{ \.\.\.\(config\.security \|\| \{\}\) \} \}\)/);
  });

  it("context.js exports the flush helper and it clears cache state", async () => {
    const ctx = require(path.join(root, "src/runtime/sdk/context.js"));
    expect(typeof ctx._flushSystemPromptCache).toBe("function");
    // must not throw even when called repeatedly
    expect(() => { ctx._flushSystemPromptCache(); ctx._flushSystemPromptCache(); }).not.toThrow();
  });

  it("instruction-engine keeps language rules present (fallback path parity)", () => {
    const ie = fs.readFileSync(path.join(root, "src/runtime/instruction-engine.js"), "utf8");
    expect(ie).toContain("buildLanguage");
    expect(ie).toContain("responseLangMode");
  });
});

// [guard-drift re-anchor 2026-12-19] src/ipc/security-config-handlers.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
