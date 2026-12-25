"use strict";
/**
 * Setup Context block — USER SETUP live state in the system prompt.
 *
 * Pins the THREE-LAYER contract agreed with Boss on 2026-12-21:
 *   1. CONNECTED      → named
 *   2. NOT CONNECTED  → count + categories ONLY, never names (no pre-picked 5)
 *   3. MCP / SKILLS   → counts only (details already injected elsewhere)
 * Also pins: never throws, bounded by MAX_CHARS, wired into BOTH prompt paths.
 */
const fs = require("fs");
const path = require("path");
const { buildSetupContext, MAX_CHARS } = require("../../runtime/sdk/setup-context-block.js");

const REPO = path.resolve(__dirname, "../../..");
const SPB_SRC = fs.readFileSync(path.join(REPO, "src/runtime/sdk/system-prompt-builder.js"), "utf8");

describe("setup-context-block — USER SETUP live block", () => {
  const KEYS = ["integrationManager", "calendarIntelligence", "mcpManager", "pluginSlotManager"];
  const saved = {};
  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = global[k];
      global[k] = undefined;
    }
  });
  afterEach(() => {
    for (const k of KEYS) global[k] = saved[k];
  });

  it("returns empty string when nothing is connected AND no apps are found", () => {
    const apps = require("../../runtime/sdk/installed-apps.js");
    const orig = apps.listInstalledApps;
    apps.listInstalledApps = () => [];
    try {
      expect(buildSetupContext()).toBe("");
    } finally {
      apps.listInstalledApps = orig;
    }
  });

  it("surfaces installed apps — the LLM can act on what the user already has", () => {
    const apps = require("../../runtime/sdk/installed-apps.js");
    const orig = apps.listInstalledApps;
    apps.listInstalledApps = () => ["Excel", "FileZilla", "Notion", "Zoom"];
    try {
      const out = buildSetupContext();
      expect(out).toContain("Installed apps (4)");
      expect(out).toMatch(/Excel/);
      expect(out).toMatch(/FileZilla/);
    } finally {
      apps.listInstalledApps = orig;
    }
  });

  it("names CONNECTED integrations", () => {
    global.integrationManager = { getConnectedIds: () => ["gmail", "notion"] };
    const out = buildSetupContext();
    expect(out).toContain("## ⚙️ USER SETUP");
    expect(out).toMatch(/Connected integrations:.*gmail.*notion/);
  });

  it("NOT-connected line carries count + categories ONLY — never names", () => {
    global.integrationManager = {
      getConnectedIds: () => [],
      getCapabilityCatalog: () => new Array(180).fill({}),
    };
    const out = buildSetupContext();
    expect(out).toMatch(/Not connected: 180\+/);
    expect(out).toContain("Email, Calendar, Storage");
    expect(out).toMatch(/Do NOT list them unprompted/);
    expect(out).not.toMatch(/shopify|salesforce|hubspot/i);
  });

  it("MCP + skills are COUNTS ONLY (no per-name detail duplication)", () => {
    global.mcpManager = { getServerInstructions: () => [{ serverId: "notion-mcp", instructions: "x" }] };
    global.pluginSlotManager = { getSkillCatalog: () => new Array(271).fill({}) };
    const out = buildSetupContext();
    expect(out).toMatch(/MCP: 1 server/);
    expect(out).toMatch(/Skills: 271/);
    expect(out).not.toContain("notion-mcp");
  });

  it("is bounded by MAX_CHARS even with many connectors", () => {
    global.integrationManager = {
      getConnectedIds: () => Array.from({ length: 40 }, (_, i) => "connector-" + i),
    };
    const out = buildSetupContext();
    expect(out.length).toBeLessThanOrEqual(MAX_CHARS);
  });

  it("never throws on a broken source (drops one line, not the prompt)", () => {
    global.integrationManager = {
      getConnectedIds: () => {
        throw new Error("boom");
      },
      getCapabilityCatalog: () => {
        throw new Error("boom");
      },
    };
    expect(() => buildSetupContext()).not.toThrow();
  });

  it("is wired into BOTH prompt build paths (cold + cache-hit)", () => {
    const calls = SPB_SRC.match(/_appendSetupContext\(/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(3); // 1 definition + cold + fast path
    expect(SPB_SRC).toMatch(/system\s*=\s*_appendSetupContext\(system\)/);
    expect(SPB_SRC).toMatch(/out\s*=\s*_appendSetupContext\(out\)/);
  });

  it("sits AFTER the staticPrefix cut (per-turn, never baked into the cache)", () => {
    const coldIdx = SPB_SRC.indexOf("system = _appendSetupContext(system)");
    const staticIdx = SPB_SRC.indexOf("_sysPromptCache.staticPrefix = _cutAtPerTurnTail(system)");
    expect(staticIdx).toBeGreaterThan(-1);
    expect(coldIdx).toBeGreaterThan(staticIdx);
  });

  it("surfaces stored logins from the credential vault — LABELS ONLY, never the secret", () => {
    // [single owner 2026-12-24] the registry owns + caches the vault rows (60s),
    // so the stub is only visible after invalidate().
    const vault = require("../../runtime/credential-vault.js");
    const registry = require("../../runtime/sdk/user-situation-registry.js");
    const orig = vault.listCredentials;
    vault.listCredentials = () => [
      { site: "xero.com", account: "user@example.com", secretType: "password", hasSecret: true },
      { site: "myob.com", account: "", secretType: "password", hasSecret: true },
    ];
    registry.invalidate();
    try {
      const out = buildSetupContext();
      expect(out).toContain("Stored logins (credential vault");
      expect(out).toMatch(/xero\.com/);
      expect(out).toMatch(/myob\.com/);
      expect(out).toContain("do NOT ask for these again");
    } finally {
      vault.listCredentials = orig;
      registry.invalidate();
    }
  });

  it("vault rows without a secret are ignored (pending captures never claim a login exists)", () => {
    const vault = require("../../runtime/credential-vault.js");
    const registry = require("../../runtime/sdk/user-situation-registry.js");
    const orig = vault.listCredentials;
    vault.listCredentials = () => [{ site: "half-done.example", account: "", hasSecret: false }];
    registry.invalidate();
    try {
      const out = buildSetupContext();
      expect(out).not.toContain("half-done.example");
    } finally {
      vault.listCredentials = orig;
      registry.invalidate();
    }
  });
});

// [guard-drift re-anchor 2026-12-21] pinned source touched by the cache-split unify
// (_cutAtPerTurnTail now delegates to the shared DYNAMIC_HEADINGS scanner in
// src/ai/prompt-cache-split.js, so the internal static-prefix cut and the provider
// cache split agree on where the byte-stable head ends).
// No byte/geometry assertion in this file moved — verified green by running the suite.
