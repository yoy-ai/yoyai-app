/**
 * secret-at-rest-fail-loud.test.js
 *
 * WHY (measured tonight, then read in the source): when the OS keychain is unavailable AND the local keystore cannot seal,
 * `sealSecretsForDisk` pushed the label onto `stats.unsealed[]` and then LEFT THE PLAINTEXT IN THE OBJECT. The caller only
 * console.warn'd, so the plaintext was written to config.json anyway. The file's own header claims "reported, never silently
 * sealed" — it reported, and sealed nothing.
 *
 * A machine with a locked keychain (an SSH-launched instance, a damaged keyring) would therefore persist provider keys in
 * cleartext. This pins the corrected behaviour: nothing plaintext may survive into the object that gets written, and the
 * failure must be visible in the stats.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const { sealSecretsForDisk } = nodeRequire(path.join(REPO, "src/runtime/secret-at-rest.js"));

const cfgWith = (key) => ({
  apiKeys: [{ provider: "zai-coding", key, _encrypted: false }],
});

describe("secret-at-rest fail-loud", () => {
  it("seals with the OS keychain when it is available", () => {
    const cfg = cfgWith("sk-plain-123");
    const stats = sealSecretsForDisk(cfg, {
      safeStorageAvailable: true,
      safeStorageEncrypt: (v) => Buffer.from("KC:" + v),
      keystoreEncrypt: null,
    });
    expect(stats.sealedWithKeychain).toBe(1);
    expect(cfg.apiKeys[0]._encrypted).toBe(true);
    expect(cfg.apiKeys[0].key).not.toContain("sk-plain-123");
  });

  it("falls back to the machine keystore when the keychain is unavailable", () => {
    const cfg = cfgWith("sk-plain-456");
    const stats = sealSecretsForDisk(cfg, {
      safeStorageAvailable: false,
      safeStorageEncrypt: null,
      keystoreEncrypt: (v) => "yoyfs1|" + Buffer.from(v).toString("base64"),
    });
    expect(stats.sealedWithKeystore).toBe(1);
    expect(cfg.apiKeys[0].key.startsWith("yoyfs1|")).toBe(true);
  });

  it("NEVER leaves plaintext in the object when nothing can seal it", () => {
    const cfg = cfgWith("sk-plain-789");
    const stats = sealSecretsForDisk(cfg, {
      safeStorageAvailable: false,
      safeStorageEncrypt: null,
      keystoreEncrypt: () => {
        throw new Error("keystore unavailable");
      },
    });
    expect(stats.unsealed.length).toBe(1);
    expect(stats.unsealed[0]).toMatch(/apiKeys\[0\]/);
    // The whole point: the caller writes this object to disk. No secret may survive in it.
    expect(JSON.stringify(cfg)).not.toContain("sk-plain-789");
    expect(cfg.apiKeys[0]._sealedFailed).toBe(true);
    expect(cfg.apiKeys[0]._encrypted).toBe(false);
  });

  it("treats a keystore that returns nothing as a failure, not a success", () => {
    const cfg = cfgWith("sk-plain-000");
    const stats = sealSecretsForDisk(cfg, {
      safeStorageAvailable: false,
      keystoreEncrypt: () => null,
    });
    expect(stats.unsealed.length).toBe(1);
    expect(JSON.stringify(cfg)).not.toContain("sk-plain-000");
  });
});
