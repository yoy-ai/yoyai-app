/**
 * #221 regression — the app's OWN earlier save must not come back as "an externally appended key".
 *
 * Reported by Boss 2026-12-12 22:40 (Settings → API tab): "edit a key, save — then it saves again and the same
 * key is added once more at the bottom; every time I edit, it repeats."
 *
 * Root cause: the #221 external-edit merge (PR #4985, 2026-12-07) compared the on-disk config with ONE snapshot
 * that only moved on loadConfig. Rule 6b ("both sides changed a list -> keep the entries the external side
 * appended") decided "appended" by a set-difference on the whole entry. But every save re-seals each secret with
 * a fresh IV, and a save that does not re-load first (every renderer "save-config" payload) still holds the
 * OLDER snapshot. So after the app's own edit + write, the next such save saw the file as "changed on both
 * sides" and read every re-sealed entry as an external append -> a second copy of the list was glued underneath,
 * and it grew from there.
 *
 * Fix (config-store.js, single owner):
 *   1. rule 6b compares list entries by an identity that excludes the secret and the seal-state fields
 *   2. after every successful write the snapshot becomes the state the app just wrote
 *   3. load collapses apiKeys entries that are proven identical after decryption (heals already-damaged configs)
 *
 * Runs the REAL config-store (real saveConfig, wipe-guard, external-edit merge, atomic write) against a temp
 * data root. No mocks of the units under test.
 *
 * RED on the parent (879970d33): B1' (stale payload) 2 -> 4 keys, S1' 2 -> 4 keys, H1 keeps 4 entries.
 */
const fs = require("node:fs");
const nodePath = require("node:path");
const os = require("node:os");
// vitest runs with globals: true (vitest.config.js) — describe/it/expect/beforeEach/afterEach are globals.

const ROOT = nodePath.resolve(__dirname, "..", "..");
const configStoreFactory = require(nodePath.join(ROOT, "config-store.js"));
const fileKeyring = require(nodePath.join(ROOT, "runtime/file-keyring.js"));

const CONFIG_REL = nodePath.join("system", "config.json");

function seedConfig() {
  return {
    models: [{ id: "gpt-4o-mini", provider: "openai" }],
    settings: { theme: "dark", fontSize: 14 },
    channels: {},
    personality: { userCallMe: "Boss", aiName: "YOY", mode: "normal", voice: "piper::en" },
    apiKeys: [
      { provider: "openai", key: "sk-first-openai" },
      { provider: "anthropic", key: "sk-first-anthropic" },
    ],
    approvedTools: [],
    advanced: {},
    routing: { mode: "auto", priorityList: ["openai:0", "anthropic:1"] },
    skills: {},
    context: {},
  };
}

let root;
let store;

function mkRoot() {
  const r = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-row221b-"));
  fs.mkdirSync(nodePath.join(r, "system"), { recursive: true });
  fs.writeFileSync(nodePath.join(r, CONFIG_REL), JSON.stringify(seedConfig(), null, 2), "utf8");
  return r;
}

function cfgPath(r) {
  return nodePath.join(r, CONFIG_REL);
}
function readDisk(r) {
  return JSON.parse(fs.readFileSync(cfgPath(r), "utf8"));
}
// An external editor rewrites the file. It must NOT go through saveConfig.
function externalEdit(mutate) {
  const cfg = readDisk(root);
  mutate(cfg);
  fs.writeFileSync(cfgPath(root), JSON.stringify(cfg, null, 2), "utf8");
}
function writeDisk(apiKeys, extra) {
  const cfg = seedConfig();
  cfg.apiKeys = apiKeys;
  Object.assign(cfg, extra || {});
  fs.writeFileSync(cfgPath(root), JSON.stringify(cfg, null, 2), "utf8");
}

// No OS keychain: plaintext keys are sealed by the machine-local keystore (fresh nonce per call), which is the
// same "ciphertext changes on every save" shape as the real safeStorage.
function mkStore(r) {
  return configStoreFactory({
    DATA_DIR: r,
    CONFIG_FILE: cfgPath(r),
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

// OS keychain with a NON-DETERMINISTIC cipher (fresh IV every call, like the real safeStorage).
let sealCounter = 0;
const seal = (s) => Buffer.from("v1|" + ++sealCounter + "|" + String(s), "utf8").toString("base64");
const unseal = (b) => String(Buffer.from(b).toString("utf8")).replace(/^v1\|\d+\|/, "");
function mkKeychainStore(r) {
  return configStoreFactory({
    DATA_DIR: r,
    CONFIG_FILE: cfgPath(r),
    fs,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from("v1|" + ++sealCounter + "|" + String(s), "utf8"),
      decryptString: (b) => unseal(b),
      getSelectedStorageBackend: () => "basic_text",
    },
    fileKeyring,
  });
}

// Decrypted view through the store under test. Calls loadConfig, which re-takes the snapshot — so only ever
// call it AFTER the last save a test makes.
function keysOf(s) {
  return s.loadConfig().apiKeys.map((k) => k.key);
}
function diskCount(r) {
  return readDisk(r).apiKeys.length;
}
function dupes(keys) {
  const seen = new Map();
  for (const k of keys) seen.set(k, (seen.get(k) || 0) + 1);
  return [...seen.values()].filter((n) => n > 1).length;
}

// The real UI flow: the renderer loads the config, changes ONE key, and saves the whole object.
function editFirstKey(s, newValue) {
  const cfg = s.loadConfig();
  cfg.apiKeys[0].key = newValue;
  return s.saveConfig(cfg);
}
// Every other save in the app (routing, skills, settings…) sends the full config back.
function resave(s) {
  return s.saveConfig(s.loadConfig());
}

beforeEach(() => {
  root = mkRoot();
  store = mkStore(root);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("#221 regression — keystore-sealed store", () => {
  describe("THE BUG (edit -> save -> a save that did not re-load first -> the same key repeated at the bottom)", () => {
    it("B1. a stale payload saved AFTER the app's own edit adds no copy (was 2 -> 4)", () => {
      const stale = store.loadConfig(); // captured before the edit, like a second settings panel / queued save
      expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
      expect(diskCount(root)).toBe(2);

      expect(store.saveConfig(stale).success).toBe(true); // last writer wins — but must not append

      expect(diskCount(root)).toBe(2);
      expect(dupes(keysOf(store))).toBe(0);
    });

    it("B2. three saves in a row on one captured payload still leave exactly 2 keys", () => {
      const stale = store.loadConfig();
      expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
      for (let i = 0; i < 3; i++) expect(store.saveConfig(stale).success).toBe(true);

      expect(diskCount(root)).toBe(2);
      expect(dupes(keysOf(store))).toBe(0);
    });

    it("B3. edit -> save, edit -> save: 2 keys, the newest value wins (control: fresh payloads were never the defect)", () => {
      expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
      expect(editFirstKey(store, "sk-third-openai").success).toBe(true);

      expect(diskCount(root)).toBe(2);
      expect(keysOf(store)).toEqual(["sk-third-openai", "sk-first-anthropic"]);
    });

    it("B4. ten plain re-saves after one edit never grow the list", () => {
      expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
      for (let i = 0; i < 10; i++) expect(resave(store).success).toBe(true);

      expect(diskCount(root)).toBe(2);
      expect(dupes(keysOf(store))).toBe(0);
    });
  });

  describe("GUARD RAILS — what the #221 merge exists for still holds", () => {
    it("G1. a key added OUTSIDE the app between two in-app saves is still kept, exactly once", () => {
      expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
      externalEdit((c) => {
        c.apiKeys.push({ provider: "openrouter", key: "sk-external-openrouter" });
      });
      expect(resave(store).success).toBe(true);

      const keys = keysOf(store);
      expect(diskCount(root)).toBe(3);
      expect(keys).toContain("sk-external-openrouter");
      expect(dupes(keys)).toBe(0);
    });

    it("G1b. …also when that save uses a payload captured before the external add (kept exactly once)", () => {
      const stale = store.loadConfig();
      externalEdit((c) => {
        c.apiKeys.push({ provider: "openrouter", key: "sk-external-openrouter" });
      });
      expect(store.saveConfig(stale).success).toBe(true);

      const keys = keysOf(store);
      expect(diskCount(root)).toBe(3);
      expect(keys).toContain("sk-external-openrouter");
      expect(dupes(keys)).toBe(0);
    });

    it("G1c. an externally appended entry with the SAME shape as an existing one (second key, same provider+model) is kept", () => {
      expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
      externalEdit((c) => {
        c.apiKeys.push({ provider: "openai", key: "sk-second-openai-extra" }); // differs from entry 0 only by the secret
      });
      expect(resave(store).success).toBe(true);

      const keys = keysOf(store);
      expect(diskCount(root)).toBe(3);
      expect(keys).toContain("sk-second-openai-extra");
    });

    it("G4. an externally PREPENDED key with a distinct shape is kept, and the app's own entries are not duplicated", () => {
      const stale = store.loadConfig();
      externalEdit((c) => c.apiKeys.unshift({ provider: "openai", model: "gpt-image-1", key: "sk-prepended-openai" }));
      expect(store.saveConfig(stale).success).toBe(true);

      const keys = keysOf(store);
      expect(diskCount(root)).toBe(3);
      expect(keys).toContain("sk-prepended-openai");
      expect(keys.filter((k) => k === "sk-first-openai")).toHaveLength(1);
      expect(keys.filter((k) => k === "sk-first-anthropic")).toHaveLength(1);
    });

    it("G5. an externally INSERTED key in the middle is kept, and the app's own entries are not duplicated", () => {
      const stale = store.loadConfig();
      externalEdit((c) => c.apiKeys.splice(1, 0, { provider: "mistral", key: "sk-inserted-mistral" }));
      expect(store.saveConfig(stale).success).toBe(true);

      const keys = keysOf(store);
      expect(diskCount(root)).toBe(3);
      expect(keys).toContain("sk-inserted-mistral");
      expect(keys.filter((k) => k === "sk-first-openai")).toHaveLength(1);
      expect(keys.filter((k) => k === "sk-first-anthropic")).toHaveLength(1);
    });

    it("G6. the SAME stale payload saved twice after an external append keeps the external key BOTH times", () => {
      const stale = store.loadConfig();
      externalEdit((c) => {
        c.apiKeys.push({ provider: "openrouter", key: "sk-external-openrouter" });
      });
      expect(store.saveConfig(stale).success).toBe(true);
      const after1 = diskCount(root); // read the file directly: no loadConfig between the two saves
      expect(store.saveConfig(stale).success).toBe(true);
      const after2 = diskCount(root);

      expect([after1, after2]).toEqual([3, 3]);
      expect(keysOf(store)).toContain("sk-external-openrouter");
    });

    it("G2. an in-app delete stays deleted across a later save", () => {
      const cfg = store.loadConfig();
      cfg.apiKeys.splice(1, 1);
      expect(store.saveConfig(cfg).success).toBe(true);
      expect(resave(store).success).toBe(true);

      expect(diskCount(root)).toBe(1);
      expect(keysOf(store)).toEqual(["sk-first-openai"]);
    });

    it("G3. an external edit to a section the app did not touch still wins", () => {
      expect(resave(store).success).toBe(true);
      const stale = store.loadConfig();
      externalEdit((c) => {
        c.settings.fontSize = 99;
      });
      expect(store.saveConfig(stale).success).toBe(true);
      expect(readDisk(root).settings.fontSize).toBe(99);
    });
  });

  describe("HEAL — configs already damaged by the regression", () => {
    it("H1. identical repeated entries collapse on load (first occurrence wins, order kept) and stay gone after a save", () => {
      writeDisk(
        [
          { provider: "openai", key: "sk-first-openai" },
          { provider: "anthropic", key: "sk-first-anthropic" },
          { provider: "openai", key: "sk-first-openai" },
          { provider: "anthropic", key: "sk-first-anthropic" },
        ],
        { routing: { mode: "auto", priorityList: ["openai:0", "anthropic:1", "openai:1", "anthropic:1"] } },
      );

      const cfg = store.loadConfig();
      expect(cfg.apiKeys.map((k) => k.provider)).toEqual(["openai", "anthropic"]);
      expect(cfg.apiKeys.map((k) => k.key)).toEqual(["sk-first-openai", "sk-first-anthropic"]);
      expect(Array.isArray(cfg.routing.priorityList)).toBe(true); // a stale ordinal list must not throw

      expect(resave(store).success).toBe(true);
      expect(diskCount(root)).toBe(2);
    });

    it("H2. two entries for one key with DIFFERENT models are a legitimate setup and are never collapsed", () => {
      writeDisk([
        { provider: "openai", model: "gpt-4o", key: "sk-same-openai" },
        { provider: "openai", model: "gpt-image-1", label: "OpenAI — Image & Video", key: "sk-same-openai" },
      ]);

      const cfg = store.loadConfig();
      expect(cfg.apiKeys).toHaveLength(2);
      expect(cfg.apiKeys.map((k) => k.model)).toEqual(["gpt-4o", "gpt-image-1"]);
    });

    it("H3. repeated entries that differ only by their sealed form (fresh IV per save) still collapse", () => {
      const kc = mkKeychainStore(root);
      writeDisk([
        { provider: "openai", key: seal("sk-first-openai"), _encrypted: true },
        { provider: "anthropic", key: seal("sk-first-anthropic"), _encrypted: true },
        { provider: "openai", key: seal("sk-first-openai"), _encrypted: true }, // same secret, different ciphertext
      ]);

      const cfg = kc.loadConfig();
      expect(cfg.apiKeys.map((k) => k.key)).toEqual(["sk-first-openai", "sk-first-anthropic"]);
    });

    it("H4. LOCKED entries (no keychain, no decrypted secret) are never compared, so never collapsed", () => {
      writeDisk([
        { provider: "openai", key: Buffer.from("not-a-real-blob-1").toString("base64"), _encrypted: true },
        { provider: "openai", key: Buffer.from("not-a-real-blob-2").toString("base64"), _encrypted: true },
      ]);

      const cfg = store.loadConfig();
      expect(cfg.apiKeys).toHaveLength(2);
      expect(cfg.apiKeys.every((k) => k._locked === true)).toBe(true);
    });
  });
});

describe("#221 regression — OS-keychain store with a non-deterministic cipher", () => {
  beforeEach(() => {
    store = mkKeychainStore(root);
  });

  it("S1. two saves with NO edit at all: re-sealed entries are not mistaken for external appends", () => {
    const stale = store.loadConfig();
    expect(resave(store).success).toBe(true);
    expect(store.saveConfig(stale).success).toBe(true); // the stale save re-seals every key again

    expect(diskCount(root)).toBe(2);
    expect(keysOf(store)).toEqual(["sk-first-openai", "sk-first-anthropic"]);
  });

  it("S2. edit -> save -> stale save: 2 keys, nothing repeated", () => {
    const stale = store.loadConfig();
    expect(editFirstKey(store, "sk-second-openai").success).toBe(true);
    expect(store.saveConfig(stale).success).toBe(true);

    expect(diskCount(root)).toBe(2);
    expect(dupes(keysOf(store))).toBe(0);
  });
});
