/**
 * ai-engine key handlers — regression guard (2026-09-16)
 *
 * WHY THIS EXISTS
 * Two defects lived in src/ipc/ai-engine-handlers.js and produced months of
 * misleading "all our API keys are 401 / dead" reports — including a P0 in the
 * 2026-09-16 research audit:
 *
 *   1. `path.join(_lazyDataDir(), getDATA_DIR, "config.json")` — getDATA_DIR is a
 *      FUNCTION (it's `() => DATA_DIR`), so path.join threw, the catch swallowed it,
 *      and the handler always produced keys = [] → "No API keys configured".
 *
 *   2. Reading the RAW config handed safeStorage CIPHERTEXT ("djEw…" = base64 "v10"
 *      blobs) to aiEngine.testAllKeys(). Every encrypted key therefore tested as
 *      invalid. Verified live: decrypting through the app and probing the provider
 *      APIs returned HTTP 200 for all four of Eric's keys
 *      (see research-audit/verify-search-key.js).
 *
 * The fix: load keys through the decrypting loadConfig() and drop locked/blank keys.
 * These tests fail loudly if either defect (or the path bug) returns.
 */
const path = require("path");
const fs = require("fs");

const SRC = path.join(__dirname, "..", "..", "..");
const MODULE_PATH = path.join(SRC, "src", "ipc", "ai-engine-handlers.js");

function buildHarness(decryptedKeys) {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
    removeHandler: () => {},
  };

  let tested = null;
  const relay = {
    aiEngine: {
      testAllKeys: async (keys) => {
        tested = keys;
        return keys.map((k) => ({ provider: k.provider, ok: true }));
      },
      getHealthSummary: (keys) => ({ keyCount: keys.length }),
      getFailoverLog: () => [],
      getCostSummary: () => ({ total: 0 }),
      resetStats: () => {},
    },
  };

  const deps = {
    app: { getVersion: () => "0.0.0-test", getPath: () => "/tmp" },
    mainWindow: null,
    getChatroomRelay: () => relay,
    dataDir: "/tmp/nonexistent-yoy-keyhandlers-test",
    getDATA_DIR: () => "/tmp/nonexistent-yoy-keyhandlers-test",
    loadConfig: () => ({ apiKeys: decryptedKeys, security: {} }),
    saveConfig: () => {},
    loadKillSwitch: () => {},
    QA_MODE: false,
    yoyLinkHandler: null,
  };

  require(MODULE_PATH).register(ipcMain, deps);
  return { handlers, getTested: () => tested };
}

describe("ai-engine key handlers — ciphertext & path regression guard", () => {
  test("test-keys passes DECRYPTED keys to the engine, never ciphertext", async () => {
    const plain = [
      { provider: "openai", key: "sk-proj-plaintext-value", model: "gpt-x" },
      { provider: "deepseek", key: "sk-plain-second-value", model: "deepseek-v4-flash" },
    ];
    const { handlers, getTested } = buildHarness(plain);
    const res = await handlers["ai-engine-test-keys"]();

    expect(res.available).toBe(true);
    const tested = getTested();
    expect(Array.isArray(tested)).toBe(true);
    expect(tested.length).toBe(2);
    expect(tested.some((k) => k.key === "sk-proj-plaintext-value")).toBe(true);
    // No safeStorage/file-keyring ciphertext may reach the engine
    for (const k of tested) {
      expect(k.key.startsWith("yoyfs1|")).toBe(false);
      expect(k.key.startsWith("djEw")).toBe(false);
    }
  });

  test("test-keys never reports 'No API keys configured' while keys exist", async () => {
    const { handlers } = buildHarness([
      { provider: "openai", key: "sk-live-value", model: "gpt-x" },
    ]);
    const res = await handlers["ai-engine-test-keys"]();
    expect(String(res.error || "")).not.toMatch(/No API keys configured/i);
    expect((res.results || []).length).toBeGreaterThan(0);
  });

  test("health handler receives the decrypted key list (not an empty array)", async () => {
    const { handlers } = buildHarness([
      { provider: "openai", key: "sk-live-value", model: "gpt-x" },
    ]);
    const res = await handlers["ai-engine-health"]();
    expect(res.available).toBe(true);
    expect(res.health.keyCount).toBe(1);
  });

  test("locked keys (blanked on decrypt failure) are excluded, not sent as empty strings", async () => {
    const withLocked = [
      { provider: "openai", key: "sk-live-value", model: "gpt-x" },
      { provider: "google", key: "", _locked: true, model: "gemini-x" },
    ];
    const { handlers, getTested } = buildHarness(withLocked);
    await handlers["ai-engine-test-keys"]();
    const tested = getTested() || [];
    expect(tested.length).toBe(1);
    expect(tested[0].provider).toBe("openai");
  });

  test("source guard: broken path.join(_lazyDataDir(), getDATA_DIR, …) must not return", () => {
    const src = fs.readFileSync(MODULE_PATH, "utf8");
    const code = src
      .split("\n")
      .filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l))
      .join("\n");
    expect(/path\.join\(\s*_lazyDataDir\(\)\s*,\s*getDATA_DIR/.test(code)).toBe(false);
    // Keys must be sourced through the decrypting config loader
    expect(/loadConfig\(\)/.test(code)).toBe(true);
  });
});
