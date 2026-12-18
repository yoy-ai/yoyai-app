// relay-prompt-methods-dead-import.test.js
// ---------------------------------------------------------------------------
// [P2-16 2026-10-26] Regression pin for the P2-8 failure class: a destructured
// `require()` of a name the target module does not export.
//
// relay-prompt-methods.js destructured getPath AND _buildSelfAccessContext from
// ./relay-helpers.js, which exports neither. Destructuring never throws — you
// just get `undefined` — and BOTH call sites sat inside their own try/catch, so
// the damage was invisible for ~80 days (since cf054e29b 2026-08-06):
//   * _activeModelHint stayed null on every single turn → the personality
//     prompt lost its model hint (liveConfig path was dead too)
//   * Self-Access Mode (Advanced → Developer) never injected its prompt
//
// Assertions here are behavioral where possible: they drive the real pipeline
// with a stubbed `this` and check the DATA that reaches the prompt builder, not
// just the shape of the source.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const SRC_FILE = path.join(ROOT, "src/chatroom/relay-prompt-methods.js");

// ── CI Electron stub (P1-6 failure class) ────────────────────────────────────
// GitHub runners never download the Electron binary, so ANY transitive
// `require("electron")` in the chatroom graph throws
//   "Electron failed to install correctly, please delete node_modules/electron"
// and takes the whole test file down with it. relay-helpers.js (line 8:
// `const { nativeImage } = require("electron")`) sits on that graph. We only
// assert on data/plumbing here — the real Electron APIs are never touched — so
// stub the module at the resolver boundary before any src/ require runs.
const Module = require("node:module");
const _origLoad = Module._load;
const _fakeElectron = {
  app: {
    getPath: () => os.tmpdir(),
    getAppPath: () => ROOT,
    isPackaged: false,
    on: () => {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => true,
      toPNG: () => Buffer.alloc(0),
      resize: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }),
    }),
  },
  BrowserWindow: function BrowserWindow() {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 }, scaleFactor: 1 }) },
  shell: { openExternal: async () => {} },
};
Module._load = function (request, parent, isMain) {
  if (request === "electron") return _fakeElectron;
  return _origLoad.apply(this, arguments);
};

const { applyPromptMethods } = require(path.join(ROOT, "src/chatroom/relay-prompt-methods.js"));

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-prompt-"));
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* temp cleanup only */
  }
});

// Minimal `this` — the pipeline is self-contained apart from these.
function makeRelay({ config = {} } = {}) {
  const proto = {};
  applyPromptMethods(proto);
  const calls = {};
  const self = Object.create(proto);
  self.config = config;
  self.dataDir = tmpDir;
  self.tokenBudgetManager = null;
  self._buildUnifiedSystemPrompt = (personality, modelHint) => {
    calls.modelHint = modelHint;
    return "PERSONALITY-BLOCK";
  };
  self._emitTransparency = () => {};
  return { self, calls };
}

function writeDiskConfig(cfg) {
  fs.mkdirSync(path.join(tmpDir, "system"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, "system", "config.json"), JSON.stringify(cfg, null, 2));
}

describe("P2-16 — relay-prompt-methods resolves its imports from the real modules", () => {
  it("source: getPath comes from runtime/paths, never from relay-helpers", () => {
    const src = fs.readFileSync(SRC_FILE, "utf8");
    expect(src).toMatch(/const \{ getPath \} = require\("\.\.\/runtime\/paths"\)/);
    expect(src).not.toMatch(/getPath \} = require\("\.\/relay-helpers"\)/);
  });

  it("source: _buildSelfAccessContext comes from relay-utils, never from relay-helpers", () => {
    const src = fs.readFileSync(SRC_FILE, "utf8");
    expect(src).toMatch(/const \{ _buildSelfAccessContext \} = require\("\.\/relay-utils"\)/);
    expect(src).not.toMatch(/_buildSelfAccessContext \} = require\("\.\/relay-helpers"\)/);
  });

  it("the canonical modules really export the names (no silent undefined)", () => {
    const pathsMod = require(path.join(ROOT, "src/runtime/paths.js"));
    const utilsMod = require(path.join(ROOT, "src/chatroom/relay-utils.js"));
    expect(typeof pathsMod.getPath).toBe("function");
    expect(typeof utilsMod._buildSelfAccessContext).toBe("function");
  });

  // Source-level on purpose: relay-helpers.js requires electron at the top
  // (line 8), so requiring it here dies in CI where the electron binary is not
  // downloaded — the P1-6 failure class. Text is enough to prove the old
  // target never offered these names.
  it("relay-helpers neither exports nor mentions the two names", () => {
    const helpersSrc = fs.readFileSync(path.join(ROOT, "src/chatroom/relay-helpers.js"), "utf8");
    expect(helpersSrc).not.toMatch(/getPath/);
    expect(helpersSrc).not.toMatch(/_buildSelfAccessContext/);
  });

  it("behavioral: the on-disk active model actually reaches the prompt builder", async () => {
    writeDiskConfig({
      apiKeys: [{ provider: "zai-coding-3", model: "glm-5.3" }],
      routing: { priorityList: ["zai-coding-3:0"] },
    });
    const { self, calls } = makeRelay();
    const out = await self._buildSystemPromptPipeline({ text: "hello" }, {});
    // Pre-fix this was null for every turn because getPath threw.
    expect(calls.modelHint).toEqual({ provider: "zai-coding-3", model: "glm-5.3" });
    expect(out.fullSystemPrompt).toContain("PERSONALITY-BLOCK");
  });

  it("behavioral: disk aiModels.activeModel is folded into liveConfig", async () => {
    writeDiskConfig({ aiModels: { activeModel: "glm-5.3" } });
    const { self } = makeRelay({ config: {} });
    const out = await self._buildSystemPromptPipeline({ text: "hello" }, {});
    expect(out.liveConfig.aiModels.activeModel).toBe("glm-5.3");
  });

  it("behavioral: Self-Access Mode prompt is injected when enabled", async () => {
    const { self } = makeRelay({ config: { advanced: { dev: { selfAccess: true } } } });
    const out = await self._buildSystemPromptPipeline({ text: "hello" }, {});
    // Pre-fix _buildSelfAccessContext was undefined → TypeError → swallowed.
    expect(out.fullSystemPrompt).toContain("## Self-Access Mode (Developer — Enabled)");
  });

  it("behavioral: self-access stays off when the flag is off", async () => {
    const { self } = makeRelay({ config: { advanced: { dev: { selfAccess: false } } } });
    const out = await self._buildSystemPromptPipeline({ text: "hello" }, {});
    expect(out.fullSystemPrompt).not.toContain("## Self-Access Mode");
  });
});
