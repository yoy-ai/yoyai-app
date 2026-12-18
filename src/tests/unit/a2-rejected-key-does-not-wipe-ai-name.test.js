// a2-rejected-key-does-not-wipe-ai-name.test.js — Charles 03:35 row (verify-8hkdmm).
//
// JOURNEY: set an AI name, then try to save an API key the validator REJECTS.
// PASS = the save is refused with an error AND the AI name is still there after
// reload. FAIL = refusing the key also loses the name (a refusal must not
// destroy unrelated settings).
//
// Why the name could plausibly die on this journey (the real defect shape):
// the renderer auto-saves personality around Settings tab activity — including
// API-key save attempts — and that auto-save can fire BEFORE the Settings DOM
// fields are populated, i.e. with a BLANK aiName. The 2026-09-23 AI-NAME-WIPE
// guard in save-personality exists exactly for this. This journey test proves
// the composed story end-to-end at the same seams a real restart exercises:
//   1. renderer layer  — a rejected key is refused BEFORE saveApiKeys (no store write)
//   2. journey layer   — the blank-aiName auto-save around that refusal preserves the name
//   3. reload layer    — a BRAND-NEW store instance over the same disk file still has the name
//
// Layer 2/3 drive the REAL registrar (src/ipc/personality-handlers.js) with a
// REAL config-store over a temp file — same harness family as
// personality-persists.test.js and personality-handlers-ipc-smoke.test.js.

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const configStoreFactory = require("../../config-store.js");
const registerPersonalityHandlers = require("../../ipc/personality-handlers.js");

// ── Layer 1 harness: real renderer addApiKey() in a VM sandbox ──────────────
const RENDERER_SRC = path.resolve(__dirname, "../../renderer/js/api-keys-mgmt.js");

function fakeElement(value = "", extra = {}) {
  return {
    value,
    checked: false,
    textContent: "",
    innerHTML: "",
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    addEventListener() {},
    appendChild() {},
    insertBefore() {},
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    ...extra,
  };
}

function runAddApiKeyRejected() {
  const toasts = [];
  const saved = [];
  const elements = {
    "new-api-key": fakeElement("sk-corrupted-not-a-real-key"),
    "new-key-provider": fakeElement("openai"),
    "new-key-model": fakeElement("gpt-4o-mini"),
    "smart-route-toggle": fakeElement(),
  };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    document: {
      getElementById: (id) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => fakeElement(),
      body: fakeElement(),
      addEventListener() {},
    },
    window: {
      YOY: {
        // The validator's definitive REJECTION (kind is a real verdict, not "unknown")
        validateApiKey: async () => ({ valid: false, error: "Invalid API key format", kind: "format" }),
        saveApiKeys: async (keys) => {
          saved.push(keys);
        },
        saveRouting: async () => ({}),
        invoke: async () => ({}),
      },
    },
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    _fetchConfig: async () => ({ apiKeys: [] }),
    renderApiKeys: () => {},
    updateApiStatus: () => {},
    updateRoutingDropdowns: () => {},
    updateModelDropdown: () => {},
    __out: {},
  };
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(RENDERER_SRC, "utf8");
  vm.runInNewContext(
    `let editingApiKeyIndex = -1; let apiKeys = [];\n${code}\n;__out.addApiKey = addApiKey;`,
    sandbox,
    { filename: RENDERER_SRC },
  );
  return { run: sandbox.__out.addApiKey, toasts, saved };
}

// ── Layers 2+3 harness: real registrar over a real temp store ───────────────
function makeJourney() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-a2-rejkey-"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({}), "utf8");
  const mkStore = () => {
    const ctx = {
      fs,
      CONFIG_FILE: file,
      DATA_DIR: dir,
      saveFile: (p, data) => fs.writeFileSync(p, data, "utf8"),
      fsSync: fs,
    };
    return configStoreFactory(ctx);
  };

  const handlers = {};
  const ipcMain = { handle: (channel, fn) => { handlers[channel] = fn; } };
  const store = mkStore();
  registerPersonalityHandlers(ipcMain, {
    loadConfig: () => store.loadConfig(),
    saveConfig: (c) => store.saveConfig(c),
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
    chatroomRelay: () => null, // boot-window shape: no relay yet, pending-sdk path
  });
  return { handlers, file, mkStore };
}

describe("A2 settings:rejected-key-does-not-wipe-ai-name", () => {
  it("layer 1 — a validator-rejected key is refused with an error and never reaches the store", async () => {
    const { run, toasts, saved } = runAddApiKeyRejected();
    await run();
    expect(saved).toHaveLength(0); // the refusal never called saveApiKeys
    expect(toasts.some((t) => t.kind === "error")).toBe(true); // the user was told why
  });

  it("journey — set a name, refuse a bad key, blank auto-save fires, reload: the name survives", async () => {
    const { handlers, file, mkStore } = makeJourney();

    // Step 1 — the user sets an AI name.
    handlers["save-personality"](null, { aiName: "Jarvis", mode: "witty", style: "concise" });

    // Step 2 — the user tries to save a key the validator rejects. The renderer
    // refuses before any IPC (layer 1), but the Settings auto-save that fires
    // around an API-key attempt can still land with a BLANK aiName (DOM not yet
    // populated). Simulate exactly that payload:
    handlers["save-personality"](null, { mode: "witty", style: "concise", aiName: "" });

    // Step 3 — belt-and-braces: even if a rejected key HAD leaked past the
    // renderer gate to the main-process handler, save-api-keys is a
    // read-modify-write that must not touch the personality section.
    handlers["save-api-keys"](null, { keys: [] });

    // Step 4 — RELOAD: a brand-new store over the same disk file, i.e. what
    // the next launch of the app actually sees.
    const fresh = mkStore();
    const reloaded = fresh.loadConfig();

    expect(reloaded.personality.aiName).toBe("Jarvis"); // the name survived the refusal journey
    expect(reloaded.personality.mode).toBe("witty"); // and so did the unrelated setting
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(onDisk.personality.aiName).toBe("Jarvis"); // disk agrees, not just memory
  });

  it("journey control — an explicit NEW name still wins over the stored one (guard is prev-gated, not incoming-gated)", async () => {
    const { handlers, mkStore } = makeJourney();
    handlers["save-personality"](null, { aiName: "Jarvis", mode: "normal" });
    handlers["save-personality"](null, { aiName: "Friday", mode: "normal" });
    const reloaded = mkStore().loadConfig();
    expect(reloaded.personality.aiName).toBe("Friday");
  });
});
