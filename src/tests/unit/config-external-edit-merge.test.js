/**
 * #221 — config save must not silently clobber an external edit made while the app runs.
 *
 * Defect: saveConfig() writes the whole in-memory payload over config.json. There is no
 * read-merge, so a key added to the file by an external editor (or another process)
 * while the app is running disappears on the next save.
 *
 * Rule (Charles 2026-12-07, reply on #221) — ONE snapshot of the on-disk config taken at
 * load time; at save, for each on-disk key that memory did not send:
 *   - absent from BOTH the load snapshot and memory  -> externally added   -> KEEP
 *   - present in the load snapshot but absent from memory -> app deleted it -> stays deleted
 *   - edited on both sides                           -> in-memory wins (documented)
 * The one-snapshot guard exists because plain "keep every on-disk key memory lacks" would
 * RESURRECT a key the app deliberately deleted (user removes an API key in-app).
 *
 * Runs the REAL config-store (real saveConfig, real wipe-guard, real atomic write) against a
 * temp data root. No mocks of the units under test.
 *
 * RED on parent (84aaa9da4): saveConfig has no read-merge at all.
 */
const fs = require("node:fs");
const nodePath = require("node:path");
const os = require("node:os");
// vitest runs with globals: true (vitest.config.js) — describe/it/expect/beforeEach/afterEach are globals.

const ROOT = nodePath.resolve(__dirname, "..", "..");
const configStoreFactory = require(nodePath.join(ROOT, "config-store.js"));
const fileKeyring = require(nodePath.join(ROOT, "runtime/file-keyring.js"));

const CONFIG_REL = nodePath.join("system", "config.json");

// ── fixture: real-shaped config, plaintext (no keystore dependency) ─────────
function seedConfig() {
  return {
    models: [{ id: "gpt-4o-mini", provider: "openai" }],
    settings: { theme: "dark", fontSize: 14 },
    channels: {},
    voice: { enabled: true, id: "kokoro::af_bella", lang: "en" },
    personality: { userCallMe: "Boss", aiName: "Hugo", mode: "normal", voice: "piper::en" },
    security: { microphone: true, camera: false },
    apiKeys: [{ provider: "openai", key: "sk-plain-openai" }],
    approvedTools: [],
    advanced: {},
    proactive: {},
    routing: { mode: "auto", priorityList: ["openai:0"] },
    skills: {},
    context: {},
  };
}

function mkRoot() {
  const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-row221-"));
  fs.mkdirSync(nodePath.join(root, "system"), { recursive: true });
  fs.writeFileSync(nodePath.join(root, CONFIG_REL), JSON.stringify(seedConfig(), null, 2), "utf8");
  return root;
}

function cfgPath(root) {
  return nodePath.join(root, CONFIG_REL);
}
function readDisk(root) {
  return JSON.parse(fs.readFileSync(cfgPath(root), "utf8"));
}
// An external editor rewrites the file. It must NOT go through saveConfig.
function externalEdit(root, mutate) {
  const cfg = readDisk(root);
  mutate(cfg);
  fs.writeFileSync(cfgPath(root), JSON.stringify(cfg, null, 2), "utf8");
}

function mkStore(root) {
  return configStoreFactory({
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
  });
}

let root;
let store;

beforeEach(() => {
  root = mkRoot();
  store = mkStore(root);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

// THE REAL SEQUENCE that #221 describes:
//   1. the app LOADS its working copy  (this is the payload it will later save)
//   2. an external editor / another process rewrites config.json on disk
//   3. the app saves that captured (now stale) payload, with one unrelated change
// Step 2 MUST sit between load and save. The first draft of this file loaded the
// config inside the save helper, so the external edit had already been folded into
// the payload before the save — all 16 cases came out green on the unmodified
// parent and the file proved nothing.
function loadThenExternalEdit(mutate) {
  const payload = store.loadConfig(); // step 1
  externalEdit(root, mutate); // step 2
  payload.settings.theme = "light"; // step 3 — unrelated in-app change
  return payload;
}

// No external edit at all: the app loads, makes one in-app change, saves.
// For the control case and the guard rails, where the merge is NOT the subject.
function appPayload() {
  const payload = store.loadConfig();
  payload.settings.theme = "light";
  return payload;
}

describe("#221 external edit vs in-app save — real config-store", () => {
  describe("CONTROL (expected green on parent — proves the harness is live)", () => {
    it("C1. a normal in-app save persists the app's own change", () => {
      const res = store.saveConfig(appPayload());
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.theme).toBe("light");
    });

    it("C2. an EXTERNALLY-ADDED TOP-LEVEL section already survives (section-wipe guard, 2026-11-23)", () => {
      externalEdit(root, (c) => {
        c.extSection = { added: "outside" };
      });
      const res = store.saveConfig(loadThenExternalEdit(() => {}));
      expect(res.success).toBe(true);
      expect(readDisk(root).extSection).toEqual({ added: "outside" });
    });
  });

  describe("CASE 1 — an external ADD survives the next in-app save", () => {
    it("1a. externally-added NESTED key inside an existing object section", () => {
      const res = store.saveConfig(
        loadThenExternalEdit((c) => {
          c.settings.newNestedKey = "added-outside";
        }),
      );
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.newNestedKey).toBe("added-outside");
    });

    it("1b. externally-added key inside a map-shaped section (channels)", () => {
      const res = store.saveConfig(
        loadThenExternalEdit((c) => {
          c.channels.telegram = { enabled: true, token: "tok-ext" };
        }),
      );
      expect(res.success).toBe(true);
      expect(readDisk(root).channels.telegram).toEqual({ enabled: true, token: "tok-ext" });
    });

    it("1c. externally-added entry in a LIST section is kept (list keyed by 'provider')", () => {
      const res = store.saveConfig(
        loadThenExternalEdit((c) => {
          c.apiKeys.push({ provider: "anthropic", key: "sk-plain-anthropic" });
        }),
      );
      expect(res.success).toBe(true);
      const providers = readDisk(root).apiKeys.map((k) => k.provider);
      expect(providers).toEqual(expect.arrayContaining(["openai", "anthropic"]));
    });

    it("1d. external EDIT to an existing scalar that the app did not touch", () => {
      const res = store.saveConfig(
        loadThenExternalEdit((c) => {
          c.settings.fontSize = 99;
        }),
      );
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.fontSize).toBe(99);
    });

    it("1e. survives across TWO app saves (merge must be stable, not one-shot)", () => {
      const first = loadThenExternalEdit((c) => {
        c.settings.newNestedKey = "added-outside";
      });
      store.saveConfig(first);
      store.saveConfig(appPayload());
      expect(readDisk(root).settings.newNestedKey).toBe("added-outside");
    });
  });

  describe("CASE 2 — an app-side DELETE is not resurrected", () => {
    it("2a. nested key the app removed from its payload stays deleted", () => {
      const payload = store.loadConfig();
      delete payload.settings.fontSize;
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(readDisk(root).settings).not.toHaveProperty("fontSize");
    });

    it("2b. an API key the user removed in-app stays removed", () => {
      externalEdit(root, (c) => {
        c.apiKeys.push({ provider: "anthropic", key: "sk-plain-anthropic" });
      });
      // load AFTER the external edit, then the user deletes anthropic in-app
      const payload = store.loadConfig();
      payload.apiKeys = payload.apiKeys.filter((k) => k.provider !== "anthropic");
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(readDisk(root).apiKeys.map((k) => k.provider)).toEqual(["openai"]);
    });

    it("2c. a channel the app disconnected in-app stays disconnected", () => {
      const payload = store.loadConfig();
      payload.channels = {};
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(readDisk(root).channels).toEqual({});
    });
  });

  describe("CASE 3 — both sides edited the same key -> in-memory wins", () => {
    it("3a. same scalar edited outside AND in-app: the app's value is written", () => {
      externalEdit(root, (c) => {
        c.settings.fontSize = 77;
      });
      const payload = store.loadConfig(); // app reads fontSize 77
      payload.settings.fontSize = 42; // user then sets 42 in-app
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.fontSize).toBe(42);
    });

    it("3b. the app changes a key the external editor also changed, picked up via a stale payload", () => {
      const stale = store.loadConfig(); // app's copy: theme "dark"
      externalEdit(root, (c) => {
        c.settings.theme = "blue";
      });
      stale.settings.theme = "light"; // in-app edit from the stale copy
      const res = store.saveConfig(stale);
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.theme).toBe("light");
    });
  });

  describe("GUARD RAILS — the merge must not break what already works", () => {
    it("G1. explicitClear still clears a section (wipe-guard contract is untouched)", () => {
      const payload = store.loadConfig();
      payload.apiKeys = [];
      payload._explicitClear = ["apiKeys"];
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(readDisk(root).apiKeys).toEqual([]);
      expect(readDisk(root)).not.toHaveProperty("_explicitClear");
    });

    it("G2. a PARTIAL save (missing sections) still preserves every omitted section on disk", () => {
      const res = store.saveConfig({ settings: { theme: "light" } });
      expect(res.success).toBe(true);
      const disk = readDisk(root);
      expect(disk.apiKeys.map((k) => k.provider)).toEqual(["openai"]);
      expect(disk.routing).toEqual({ mode: "auto", priorityList: ["openai:0"] });
      expect(disk.personality.aiName).toBe("Hugo");
    });

    it("G3. a corrupted config.json on disk does not crash the save (fail-open, same as wipe-guard)", () => {
      const payload = appPayload();
      fs.writeFileSync(cfgPath(root), "{ not json", "utf8");
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.theme).toBe("light");
    });

    it("G4. no helper bookkeeping keys leak into the file", () => {
      const res = store.saveConfig(appPayload());
      expect(res.success).toBe(true);
      const keys = Object.keys(readDisk(root));
      expect(keys.filter((k) => k.startsWith("_"))).toEqual([]);
    });

    // ── value-level rules (the first merge draft only compared key PRESENCE, so these
    //    two were still being clobbered: the payload carried the key, so memory "won"
    //    even though the app had never touched the value) ──
    it("G5. external edit to a DEEPLY nested scalar the app did not touch survives", () => {
      externalEdit(root, (c) => {
        c.security.nested = { deep: { flag: "outside" } };
      });
      const stale = store.loadConfig(); // app reads security.nested.deep.flag = "outside"
      externalEdit(root, (c) => {
        c.security.nested.deep.flag = "outside-v2";
      });
      stale.settings.theme = "light"; // unrelated in-app change
      const res = store.saveConfig(stale);
      expect(res.success).toBe(true);
      expect(readDisk(root).security.nested.deep.flag).toBe("outside-v2");
    });

    it("G6. both sides appended to the SAME list: the app's order is kept and the external entry is not lost", () => {
      const stale = store.loadConfig();
      externalEdit(root, (c) => {
        c.apiKeys.push({ provider: "anthropic", key: "sk-plain-anthropic" });
      });
      stale.apiKeys.push({ provider: "groq", key: "sk-plain-groq" }); // in-app add
      stale.settings.theme = "light";
      const res = store.saveConfig(stale);
      expect(res.success).toBe(true);
      expect(readDisk(root).apiKeys.map((k) => k.provider)).toEqual(["openai", "groq", "anthropic"]);
    });

    it("G7. a key the app edited IN-PLACE wins over an external edit to that same key (documented: memory wins)", () => {
      const stale = store.loadConfig();
      externalEdit(root, (c) => {
        c.settings.fontSize = 77;
      });
      stale.settings.fontSize = 42;
      stale.settings.theme = "light";
      const res = store.saveConfig(stale);
      expect(res.success).toBe(true);
      expect(readDisk(root).settings.fontSize).toBe(42);
    });

    it("G8. anti-resurrection guard is driven by the SNAPSHOT, not by a keep-everything rule", () => {
      // The app deletes fontSize in-app, saves, then makes a SECOND save.
      // A naive "keep every on-disk key the payload lacks" would bring fontSize
      // back on the second save. It must stay gone.
      const payload = store.loadConfig();
      delete payload.settings.fontSize;
      store.saveConfig(payload);
      store.saveConfig(appPayload());
      expect(readDisk(root).settings).not.toHaveProperty("fontSize");
    });
  });
});
