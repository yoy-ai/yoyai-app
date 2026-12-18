"use strict";
/**
 * OPS/app:personality-voice-reset-on-boot — app-level acceptance test.
 *
 * Defect (user-visible): a user's chosen TTS voice is silently reset. The renderer
 * auto-save payload is built from the live Settings DOM —
 *   src/renderer/js/personality-settings.js:184
 *     voice: document.getElementById("voice-select")?.value || ""
 * — so a save that fires BEFORE the picker is populated sends `voice: ""`, and
 *   src/ipc/personality-handlers.js:66  config.personality = personality;
 * replaces the whole personality block with no per-field guard for `voice`
 * (the aiName field HAS such a guard, lines 59-67). Result: "native::Sinji" -> "".
 *
 * This test drives the REAL chain, no mocks of the units under test:
 *   setupPaths() -> whenreadyBootConfig() -> runBootConfigMigrations()
 * and invokes the REAL save-personality / reset-personality IPC handlers, with a
 * temp data root seeded from a real-shaped config.json (never Boss's live config).
 */
const fs = require("fs");
const nodePath = require("path");
const os = require("os");
const crypto = require("crypto");

const ROOT = nodePath.resolve(__dirname, "../..");
const configStoreFactory = require(nodePath.join(ROOT, "config-store.js"));
const setupPathsFactory = require(nodePath.join(ROOT, "setup-paths.js"));
const whenreadyBootConfig = require(nodePath.join(ROOT, "main/whenready-boot-config.js"));
const registerPersonalityHandlers = require(nodePath.join(ROOT, "ipc/personality-handlers.js"));
const fileKeyring = require(nodePath.join(ROOT, "runtime/file-keyring.js"));

const CONFIG_REL = nodePath.join("system", "config.json");

// ── fixture: real-shaped config, plaintext (no keystore dependency) ─────────
function seedConfig(voice) {
  return {
    models: [{ id: "gpt-4o-mini", provider: "openai" }],
    settings: { theme: "dark" },
    channels: { telegram: { enabled: true } },
    personality: {
      userCallMe: "Boss",
      aiName: "Hugo",
      mode: "normal",
      formality: 3,
      length: 2,
      emoji: 1,
      responseFormat: "prose",
      topicFocus: "general",
      messageOpener: "",
      alwaysDo: "",
      neverDo: "",
      customSystemPrompt: "",
      responseLangMode: "specified",
      responseLang: "zh-HK",
      commStyle: "efficient",
      voice,
    },
    security: { microphone: true, camera: false },
    apiKeys: [],
    approvedTools: [],
    advanced: {},
    proactive: {},
    routing: {},
    skills: {},
    context: {},
  };
}

function mkRoot(voice) {
  const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-voice-accept-"));
  fs.mkdirSync(nodePath.join(root, "system"), { recursive: true });
  fs.writeFileSync(nodePath.join(root, CONFIG_REL), JSON.stringify(seedConfig(voice), null, 2), "utf8");
  return root;
}

function cfgPath(root) {
  return nodePath.join(root, CONFIG_REL);
}
function readVoiceFromDisk(root) {
  const c = JSON.parse(fs.readFileSync(cfgPath(root), "utf8"));
  return c?.personality?.voice;
}
function fileStamp(root) {
  const b = fs.readFileSync(cfgPath(root));
  const st = fs.statSync(cfgPath(root));
  return { size: b.length, sha: crypto.createHash("sha256").update(b).digest("hex"), mtimeMs: st.mtimeMs };
}

// ── one real boot: setupPaths -> whenreadyBootConfig -> runBootConfigMigrations ──
function boot(root) {
  const configCtx = {
    DATA_DIR: root,
    CONFIG_FILE: cfgPath(root),
    fs,
    safeStorage: {
      isEncryptionAvailable: () => false,
      decryptString: () => {
        throw new Error("no-keychain");
      },
      encryptString: (s) => Buffer.from(String(s), "utf8"),
      getSelectedStorageBackend: () => "basic_text",
    },
    fileKeyring,
  };
  const store = configStoreFactory(configCtx);
  const app = { getPath: () => root, getAppPath: () => ROOT, setPath: () => {} };

  const { setupPaths } = setupPathsFactory({
    DATA_DIR: root,
    CONFIG_FILE: null,
    MEMORY_DIR: null,
    configCtx,
    loadConfig: store.loadConfig,
    saveConfig: store.saveConfig,
    migrateAppDataIfNeeded: () => {},
    initWorkspace: () => {},
    cleanupOldMedia: () => {},
    HQ_CONFIG: null,
    app,
    fs,
    path: nodePath,
  });

  whenreadyBootConfig({
    setupPaths,
    initTelemetry: () => {},
    loadConfig: store.loadConfig,
    saveConfig: store.saveConfig,
  });

  return store;
}

// ── the renderer's own payload builder (personality-settings.js:152-187) ────
function rendererPayload(voiceValue) {
  return {
    userCallMe: "Boss",
    name: "Boss",
    userName: "Boss",
    userTitle: "Boss",
    userCity: "",
    userCountry: "AU",
    aiName: "Hugo",
    langPrimary: "zh-HK",
    cvEmotion: "neutral",
    langSecondary: "en",
    mode: "normal",
    formality: 3,
    length: 2,
    emoji: 1,
    responseFormat: "prose",
    topicFocus: "general",
    messageOpener: "",
    alwaysDo: "",
    neverDo: "",
    customSystemPrompt: "",
    responseLangMode: "specified",
    responseLang: "zh-HK",
    voice: voiceValue, // :184 `document.getElementById("voice-select")?.value || ""`
    commStyle: "efficient",
  };
}

function registerHandlers(store) {
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  registerPersonalityHandlers(ipcMain, {
    loadConfig: store.loadConfig,
    saveConfig: store.saveConfig,
    BrowserWindow: null,
    chatroomRelay: () => null,
  });
  return handlers;
}

describe("personality.voice must survive a boot auto-save with an unpopulated picker", () => {
  it("boot chain alone never rewrites the config file (boot1 identical to boot2)", () => {
    const root = mkRoot("native::Sinji");
    boot(root);
    const s1 = fileStamp(root);
    boot(root);
    const s2 = fileStamp(root);
    expect(s2.sha).toBe(s1.sha);
    expect(s2.size).toBe(s1.size);
    expect(readVoiceFromDisk(root)).toBe("native::Sinji");
  });

  it("control: a populated picker payload persists the chosen voice", async () => {
    const root = mkRoot("native::Sinji");
    const store = boot(root);
    const save = registerHandlers(store).get("save-personality");
    const res = await save({}, rendererPayload("kokoro::af_bella"));
    expect(res.success).toBe(true);
    expect(readVoiceFromDisk(root)).toBe("kokoro::af_bella");
  });

  it('DEFECT: blank voice payload (picker not populated -> "") must NOT wipe the saved voice', async () => {
    const root = mkRoot("native::Sinji");
    const store = boot(root);
    const save = registerHandlers(store).get("save-personality");

    expect(readVoiceFromDisk(root)).toBe("native::Sinji");
    const res = await save({}, rendererPayload(""));
    expect(res.success).toBe(true);
    // The user made no choice — the saved voice must survive verbatim.
    expect(readVoiceFromDisk(root)).toBe("native::Sinji");
  });

  it("a blank auto-save must not erase the voice across the next boot either", async () => {
    const root = mkRoot("native::Sinji");
    const store = boot(root);
    const save = registerHandlers(store).get("save-personality");
    await save({}, rendererPayload(""));
    boot(root); // real chain again, no user action
    expect(readVoiceFromDisk(root)).toBe("native::Sinji");
  });

  it("explicit reset-personality still replaces the voice (guard must not block a deliberate reset)", async () => {
    const root = mkRoot("native::Sinji");
    const store = boot(root);
    const handlers = new Map();
    const ipcMain = { handle: (n, f) => handlers.set(n, f) };
    require(nodePath.join(ROOT, "ipc/memory-session-handlers.js")).registerMemorySessionHandlers(ipcMain, {
      loadMemory: () => [],
      getPath: (k, d) => nodePath.join(d, k),
      dataDir: root,
      fs,
      path: nodePath,
      memorySystem: null,
      log: () => {},
      loadConfig: store.loadConfig,
      saveConfig: store.saveConfig,
    });
    const res = await handlers.get("reset-personality")({});
    expect(res.success).toBe(true);
    expect(readVoiceFromDisk(root)).toBe("piper::en");
  });
});
