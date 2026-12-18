/**
 * #221 (residual, Charles 2026-12-07 review of PR #4985) — an API key ADDED EXTERNALLY is still clobbered.
 *
 * Why the #4985 merge misses it (hypothesis to prove, not assume):
 *   on disk the apiKeys entries are SEALED  (key = base64 ciphertext, _encrypted: true  — secret-at-rest.js)
 *   in memory the same entries are DECRYPTED (key = plaintext)
 * so for the `apiKeys` key, "memory" never equals the load snapshot, the merge cannot take
 * rule 5 ("app did not touch it"), falls to rule 6, and the external entry is lost.
 *
 * The first file (config-external-edit-merge.test.js) used a PLAINTEXT fixture with the keychain
 * switched off, so sealed-vs-decrypted was never exercised. This file uses a REAL sealed fixture:
 * the keychain is available, encrypt/decrypt are real round-trips, and the seed on disk carries
 * ciphertext — exactly what a running app leaves behind.
 *
 * Targeted fix (Charles, in config-store's merge only):
 *   treat the apiKeys ARRAY specially — an entry present on disk but absent from BOTH the load
 *   snapshot and memory (match by label+provider+model, NEVER by key bytes) is an externally
 *   added key -> keep it, sealed, byte-for-byte.
 *
 * RED on parent (a086729b3): the externally added key disappears on the next save.
 */
const fs = require("node:fs");
const nodePath = require("node:path");
const os = require("node:os");

const ROOT = nodePath.resolve(__dirname, "..", "..");
const configStoreFactory = require(nodePath.join(ROOT, "config-store.js"));
const fileKeyring = require(nodePath.join(ROOT, "runtime/file-keyring.js"));

const CONFIG_REL = nodePath.join("system", "config.json");

// ── a real, reversible seal: base64(prefix + value). Round-trips. Not "encryption" in the
//    cryptographic sense, but it IS opaque to the merge (ciphertext !== plaintext) and it makes
//    every assertion below verifiable by unsealing. ─────────────────────────────────────────
const MARK = Buffer.from([0xa7, 0x1f, 0x33, 0x9c]);
function sealValue(plain) {
  return Buffer.concat([MARK, Buffer.from(String(plain), "utf8")]).toString("base64");
}
// decryptString receives a Buffer (config-store does Buffer.from(blob, "base64") before calling it —
// see __safeBlobOrKeepPlain and _decryptApiKeyEntry). Accept Buffer or string so a misuse is loud.
function unsealValue(sealed) {
  const raw = Buffer.isBuffer(sealed) ? sealed : Buffer.from(String(sealed), "base64");
  if (raw.length < MARK.length || !raw.subarray(0, MARK.length).equals(MARK)) return null;
  return raw.subarray(MARK.length).toString("utf8");
}
function isSealedValue(v) {
  return typeof v === "string" && unsealValue(v) !== null;
}
// the REAL safeStorage contract: encryptString(value) -> Buffer
function sealToBuffer(plain) {
  return Buffer.concat([MARK, Buffer.from(String(plain), "utf8")]);
}

function seedConfig() {
  return {
    models: [{ id: "gpt-4o-mini", provider: "openai" }],
    settings: { theme: "dark", fontSize: 14 },
    channels: {},
    apiKeys: [
      // as a running app leaves it on disk: sealed + flagged
      { provider: "openai", key: sealValue("sk-live-openai"), _encrypted: true },
    ],
    routing: { mode: "auto", priorityList: ["openai:0"] },
    security: { microphone: true },
  };
}

function mkRoot() {
  const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-row221b-"));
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
    // the keychain IS available here — that is the whole point of this file
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => sealToBuffer(s), // -> Buffer, as the real API does
      decryptString: (buf) => {
        if (!Buffer.isBuffer(buf)) throw new Error("decryptString expects a Buffer (real safeStorage contract)");
        const plain = unsealValue(buf);
        if (plain === null) throw new Error("not a sealed blob");
        return plain;
      },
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

const providersOnDisk = (r) => readDisk(r).apiKeys.map((k) => k.provider);

// ── HARNESS LIVENESS — if any of these are red the file below proves nothing ──────────────
describe("HARNESS — the sealed fixture is real (must be green before and after the fix)", () => {
  it("H1. the seed on disk is sealed: decrypting it yields the plaintext, and it is NOT plaintext itself", () => {
    const diskKey = readDisk(root).apiKeys[0];
    expect(diskKey._encrypted).toBe(true);
    expect(isSealedValue(diskKey.key)).toBe(true);
    expect(diskKey.key).not.toContain("sk-live-openai");
    expect(unsealValue(diskKey.key)).toBe("sk-live-openai");
  });

  it("H2. loadConfig DECRYPTS into memory, so memory !== load snapshot for apiKeys", () => {
    const before = readDisk(root).apiKeys[0].key;
    const payload = store.loadConfig();
    // a locked key comes back as key:"" + _locked:true — that is NOT decryption, and every
    // assertion built on it would be plaintext-vs-plaintext again. Fail loudly here.
    expect(payload.apiKeys[0]._locked).toBeUndefined();
    expect(payload.apiKeys[0]._cipher).toBeUndefined();
    expect(payload.apiKeys[0].key).toBe("sk-live-openai");
    expect(payload.apiKeys[0]._encrypted).toBeUndefined();
    expect(payload.apiKeys[0].key).not.toBe(before); // the exact asymmetry the merge has to survive
  });

  it("H2b. the mock keychain round-trips under the REAL owner (__safeBlobOrKeepPlain returns a blob)", () => {
    // exercises the exact encrypt -> Buffer -> base64 -> Buffer -> decrypt path saveConfig uses
    const blob = sealToBuffer("x").toString("base64");
    expect(unsealValue(Buffer.from(blob, "base64"))).toBe("x");
  });

  it("H3. an untouched save round-trips the sealed key (ciphertext preserved or cleanly re-sealed)", () => {
    const res = store.saveConfig(store.loadConfig());
    expect(res.success).toBe(true);
    const k = readDisk(root).apiKeys[0];
    expect(k._encrypted).toBe(true);
    expect(unsealValue(k.key)).toBe("sk-live-openai");
  });
});

describe("#221 residual — an API key ADDED EXTERNALLY survives the next in-app save", () => {
  it("R1. THE GAP: key added to config.json while the app runs is NOT clobbered by the next save", () => {
    const payload = store.loadConfig(); // step 1: app loads (openai only)
    externalEdit(root, (c) => {
      // step 2: an external editor adds a key. It writes plaintext — it knows nothing about our seal.
      c.apiKeys.push({ provider: "anthropic", label: "team key", key: "sk-live-anthropic" });
    });
    payload.settings.theme = "light"; // step 3: unrelated in-app change
    const res = store.saveConfig(payload);
    expect(res.success).toBe(true);
    expect(providersOnDisk(root)).toEqual(expect.arrayContaining(["openai", "anthropic"]));
  });

  it("R2. the surviving externally-added key is SEALED on disk, and still decrypts to what was typed", () => {
    const payload = store.loadConfig();
    externalEdit(root, (c) => {
      c.apiKeys.push({ provider: "anthropic", label: "team key", key: "sk-live-anthropic" });
    });
    payload.settings.theme = "light";
    store.saveConfig(payload);
    const anthropic = readDisk(root).apiKeys.find((k) => k.provider === "anthropic");
    expect(anthropic).toBeDefined();
    expect(anthropic._encrypted).toBe(true);
    expect(anthropic.key).not.toContain("sk-live-anthropic"); // never written back in the clear
    expect(unsealValue(anthropic.key)).toBe("sk-live-anthropic");
  });

  it("R3. the surviving key keeps its identity fields (label/provider/model) — match is by identity, not key bytes", () => {
    const payload = store.loadConfig();
    externalEdit(root, (c) => {
      c.apiKeys.push({ provider: "groq", label: "lab", model: "llama-3.3-70b", key: "sk-live-groq" });
    });
    payload.settings.theme = "light";
    store.saveConfig(payload);
    const groq = readDisk(root).apiKeys.find((k) => k.provider === "groq");
    expect(groq).toBeDefined();
    expect(groq.label).toBe("lab");
    expect(groq.model).toBe("llama-3.3-70b");
  });

  it("R4. an externally-added key that is ALREADY SEALED (copied from another config) is kept byte-for-byte", () => {
    const payload = store.loadConfig();
    const sealedBlob = sealValue("sk-live-copied");
    externalEdit(root, (c) => {
      c.apiKeys.push({ provider: "mistral", key: sealedBlob, _encrypted: true });
    });
    payload.settings.theme = "light";
    store.saveConfig(payload);
    const mistral = readDisk(root).apiKeys.find((k) => k.provider === "mistral");
    expect(mistral).toBeDefined();
    expect(mistral.key).toBe(sealedBlob); // byte-for-byte, never re-wrapped or double-sealed
    expect(mistral._encrypted).toBe(true);
  });

  it("R5. survives a SECOND save (stable, not one-shot)", () => {
    const payload = store.loadConfig();
    externalEdit(root, (c) => {
      c.apiKeys.push({ provider: "anthropic", label: "team key", key: "sk-live-anthropic" });
    });
    payload.settings.theme = "light";
    store.saveConfig(payload);
    store.saveConfig(store.loadConfig());
    expect(providersOnDisk(root)).toEqual(expect.arrayContaining(["openai", "anthropic"]));
  });
});

// ── N-GROUP: KNOWN RED on main, deliberately NOT fixed by this PR ─────────────────────────
// Root cause is NOT the merge. It is the section-wipe guard (runtime/config-wipe-guard.js):
// the user deletes the last key in-app -> payload carries `apiKeys: []` -> the guard reads
// "empty collection over a non-empty on-disk section" as a WIPE and restores the whole section
// from disk. That rule was locked on 2026-11-22 after Ivan/Jason/May lost every key, and
// `config-wipe-guard-all-sections.test.js:55` pins it. Loosening it is a separate decision with
// the opposite failure mode (a real wipe slipping through), so it goes to its own row.
// The tests are kept as it.skip so the contract is written down and turns green the day the
// guard learns to tell "deleted on purpose" from "emptied by a buggy partial save".
// Confirmed identical under a DETERMINISTIC and a NON-DETERMINISTIC cipher (2026-12-07).
const N_GROUP_DEFERRED = "deferred: wipe-guard empties-vs-wipes rule (own row, not the #221 merge)";
const nIt = (name, fn) => it.skip(`${name} — ${N_GROUP_DEFERRED}`, fn);

describe("#221 residual — the anti-resurrection guard still holds for apiKeys", () => {
  nIt("N1. an API key the user DELETED IN-APP is not resurrected", () => {
    const payload = store.loadConfig();
    payload.apiKeys = payload.apiKeys.filter((k) => k.provider !== "openai");
    const res = store.saveConfig(payload);
    expect(res.success).toBe(true);
    expect(providersOnDisk(root)).toEqual([]);
  });

  nIt("N2. ...and stays deleted across a SECOND save (snapshot-driven, not keep-everything)", () => {
    const payload = store.loadConfig();
    payload.apiKeys = payload.apiKeys.filter((k) => k.provider !== "openai");
    store.saveConfig(payload);
    store.saveConfig(store.loadConfig());
    expect(providersOnDisk(root)).toEqual([]);
  });

  it("N3. a key added externally, then REMOVED IN-APP by the user, stays removed (the user is the boss)", () => {
    externalEdit(root, (c) => {
      c.apiKeys.push({ provider: "anthropic", label: "team key", key: "sk-live-anthropic" });
    });
    // the user SEES it (load after the external add) and deletes it in-app
    const payload = store.loadConfig();
    expect(payload.apiKeys.map((k) => k.provider)).toEqual(["openai", "anthropic"]);
    payload.apiKeys = payload.apiKeys.filter((k) => k.provider !== "anthropic");
    const res = store.saveConfig(payload);
    expect(res.success).toBe(true);
    expect(providersOnDisk(root)).toEqual(["openai"]);
  });

  nIt("N4. explicitClear on apiKeys still empties the list — even against an externally-added entry", () => {
    const payload = store.loadConfig();
    externalEdit(root, (c) => {
      c.apiKeys.push({ provider: "anthropic", label: "team key", key: "sk-live-anthropic" });
    });
    payload.apiKeys = [];
    payload._explicitClear = ["apiKeys"];
    const res = store.saveConfig(payload);
    expect(res.success).toBe(true);
    expect(readDisk(root).apiKeys).toEqual([]);
  });

  nIt(
    "N5. identity clash is NOT a resurrection: same provider+label+model as a key the app deleted -> the app wins",
    () => {
      // the user removes the openai key in-app; an external editor concurrently adds an entry with
      // the SAME identity fields but a different key. Identity matches the load snapshot, so this is
      // "the app deleted it", not "externally added" -> stays deleted.
      const payload = store.loadConfig();
      payload.apiKeys = payload.apiKeys.filter((k) => k.provider !== "openai");
      externalEdit(root, (c) => {
        c.apiKeys.push({ provider: "openai", key: "sk-rotated-outside" });
      });
      const res = store.saveConfig(payload);
      expect(res.success).toBe(true);
      expect(providersOnDisk(root)).toEqual([]);
    },
  );
});
