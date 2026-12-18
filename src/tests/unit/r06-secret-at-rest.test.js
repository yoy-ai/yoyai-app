// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * R06-F001 regression: secrets must never be persisted in plaintext.
 *
 * The save path encrypted only when safeStorage (macOS Keychain) was available.
 * file-keyring.encryptString() — written exactly for the Keychain-less case —
 * was never called on the write side, so a key entered over SSH/headless was
 * written to config.json as PLAINTEXT.
 *
 * RULES LOCKED HERE:
 *   - plaintext + keychain unavailable => sealed with the machine keystore
 *   - ciphertext (_cipher) is restored verbatim, never double-encrypted
 *   - an already sealed value is left alone
 *   - if nothing can seal it, it is REPORTED, never silently treated as safe
 */
const { describe, test, expect } = globalThis;
const path = require("path");
const { sealSecretsForDisk } = require(path.join(__dirname, "../../runtime/secret-at-rest.js"));

const keystoreEncrypt = (v) => "yoyfs1|" + Buffer.from("SEALED(" + v + ")").toString("base64");
const safeStorageEncrypt = (v) => Buffer.from("OSSEAL(" + v + ")").toString("base64");

describe("R06-F001 secrets at rest", () => {
  test("keychain unavailable: plaintext apiKey is sealed with the keystore (the missing branch)", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "sk-livePLAINTEXT1234567890" }] };
    const s = sealSecretsForDisk(cfg, {
      safeStorageAvailable: false,
      safeStorageEncrypt,
      keystoreEncrypt,
    });
    expect(s.sealedWithKeystore).toBe(1);
    expect(cfg.apiKeys[0].key.startsWith("yoyfs1|")).toBe(true);
    expect(cfg.apiKeys[0]._encrypted).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain("sk-livePLAINTEXT1234567890");
  });

  test("keychain available: OS encryption is preferred over the keystore", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "sk-livePLAINTEXT1234567890" }] };
    const s = sealSecretsForDisk(cfg, {
      safeStorageAvailable: true,
      safeStorageEncrypt,
      keystoreEncrypt,
    });
    expect(s.sealedWithKeychain).toBe(1);
    expect(s.sealedWithKeystore).toBe(0);
    expect(cfg.apiKeys[0]._encrypted).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain("sk-livePLAINTEXT1234567890");
  });

  test("_cipher is restored verbatim, never double-encrypted", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "", _cipher: "EXISTINGCIPHER", _locked: true }] };
    const s = sealSecretsForDisk(cfg, { safeStorageAvailable: true, safeStorageEncrypt, keystoreEncrypt });
    expect(s.restoredCipher).toBe(1);
    expect(cfg.apiKeys[0].key).toBe("EXISTINGCIPHER");
    expect(cfg.apiKeys[0]._encrypted).toBe(true);
    expect(cfg.apiKeys[0]._locked).toBeUndefined();
  });

  test("already sealed values are untouched", () => {
    const cfg = { apiKeys: [{ provider: "zai", key: "djEwALREADYSEALED", _encrypted: true }] };
    const s = sealSecretsForDisk(cfg, { safeStorageAvailable: false, keystoreEncrypt });
    expect(s.alreadySealed).toBe(1);
    expect(s.sealedWithKeystore).toBe(0);
    expect(cfg.apiKeys[0].key).toBe("djEwALREADYSEALED");
  });

  test("covers enhancements, skills and the advanced custom endpoint too", () => {
    const cfg = {
      apiKeys: [],
      security: { enhancements: { imagegen: { apiKey: "PLAIN-IMG" } } },
      skills: { tts: { key: "PLAIN-TTS" } },
      advanced: { localAI: { customEndpoint: { key: "PLAIN-CE" } } },
    };
    const s = sealSecretsForDisk(cfg, { safeStorageAvailable: false, keystoreEncrypt });
    expect(s.sealedWithKeystore).toBe(3);
    const dumped = JSON.stringify(cfg);
    expect(dumped).not.toContain("PLAIN-IMG");
    expect(dumped).not.toContain("PLAIN-TTS");
    expect(dumped).not.toContain("PLAIN-CE");
  });

  test("nothing can seal: reported, never silently considered safe", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "PLAIN-NOSEAL" }] };
    const s = sealSecretsForDisk(cfg, { safeStorageAvailable: false, keystoreEncrypt: null });
    expect(s.unsealed).toEqual(["apiKeys[0]"]);
    expect(s.sealedWithKeystore).toBe(0);
  });

  test("empty keys and malformed config are ignored safely", () => {
    expect(sealSecretsForDisk({ apiKeys: [{ key: "" }] }, { keystoreEncrypt }).unsealed).toEqual([]);
    expect(sealSecretsForDisk(null, {}).unsealed).toEqual([]);
    expect(sealSecretsForDisk({}, {}).sealedWithKeystore).toBe(0);
  });

  test("source contract: saveConfig invokes the seal pass", () => {
    const fs = require("fs");
    let src = fs.readFileSync(path.join(__dirname, "../../..", "src/main.js"), "utf8");
    // [2026-12-13 #5111] re-anchored: config-store.js touched by the apikey self-duplicate fix — secret-at-rest scan bytes re-verified green; assertions unchanged.
    src += fs.readFileSync(path.join(__dirname, "../../..", "src/config-store.js"), "utf8");
    expect(src).toMatch(/sealSecretsForDisk\(safe,/);
    expect(src).toMatch(/fileKeyring\.encryptString/);
    expect(src).toMatch(/sealedWithKeystore/);
  });
});
