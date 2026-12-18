/**
 * W1110-A117 pin test — secret-at-rest.js silent-catch sentinels
 * Lane: fix/secret-at-rest-silent-catch-sentinel-w1110
 * Guarantees: 2 layered-defence fall-through catch sites carry on-vocab
 * sentinel comments; R06-F001 contract (keychain -> keystore -> honest
 * unsealed reporting) unchanged; no empty catch reintroduced.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, "..", "..", "runtime", "secret-at-rest.js");
const src = readFileSync(FILE, "utf8");
const lines = src.split("\n");
const require = createRequire(import.meta.url);
const { sealSecretsForDisk } = require(FILE);

describe("W1110-A117 secret-at-rest.js silent-catch sentinels", () => {
  it("A117-0: file surface — single export intact", () => {
    // [2026-11-22 23:50 Charles] No line pin. It was 133 -> 150 for #4364 and then tripped again at 148 when the file
    // was refactored — a pin that only fires when someone legitimately edits the file is a tripwire on progress, not a
    // guarantee. What matters is the surface: exactly one export, and the fail-loud contract below. Growth is bounded by
    // the empty-catch ratchet and by A117-4, not by a line count.
    expect(lines.length).toBeGreaterThan(100);
    expect(src).toContain("function sealSecretsForDisk(cfg, opts = {}) {");
    expect(src).toMatch(/module\.exports\s*=\s*\{\s*sealSecretsForDisk\s*\};/);
  });

  it("A117-1: keychain fall-through catch (~L84) has on-vocab sentinel", () => {
    // [2026-11-22 23:50] Context window widened: the file was refactored and the catch moved. Slice by anchor, not by
    // absolute line numbers, so an unrelated edit above cannot silently un-pin the sentinel.
    const _kc = src.indexOf("stats.sealedWithKeychain++");
    const ctx = src.slice(Math.max(0, _kc - 700), _kc + 400);
    expect(ctx).toContain("safeStorageEncrypt(");
    expect(ctx).toContain("stats.sealedWithKeychain++");
    expect(ctx).toMatch(/catch \(_\) \{\s*\/\* intentional[^]*fall through[^]*non-fatal[^]*\*\//);
  });

  it("A117-2: keystore fall-through catch (~L102) has on-vocab sentinel", () => {
    const _ks = src.indexOf("stats.sealedWithKeystore++");
    const ctx = src.slice(Math.max(0, _ks - 700), _ks + 400);
    expect(ctx).toContain("keystoreEncrypt(");
    expect(ctx).toContain("stats.sealedWithKeystore++");
    expect(ctx).toMatch(/catch \(_\) \{\s*\/\* intentional[^]*fall through[^]*unsealed[^]*\*\//);
  });

  it("A117-3: R06-F001 contract pins — layered order + honest reporting", () => {
    expect(src.indexOf("safeStorageAvailable && typeof safeStorageEncrypt")).toBeLessThan(
      src.indexOf('typeof keystoreEncrypt === "function"'),
    ); // keychain first
    expect(src).toContain("stats.unsealed.push(label);"); // never silently pretend-sealed
    expect(src).toContain("never double-encrypted"); // header contract
    expect(src).toContain('reported, never silently "sealed"');
  });

  it("A117-4: regression guard — zero empty catch bodies remain", () => {
    const empties = src.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || [];
    expect(empties.length).toBe(0);
  });

  it("A117-5: functional pin — keychain failure falls through to keystore; both-fail reports unsealed", () => {
    // keychain throws -> keystore seals
    let cfg = { apiKeys: [{ name: "A", key: "sk-plain" }] };
    let stats = sealSecretsForDisk(cfg, {
      safeStorageAvailable: true,
      safeStorageEncrypt: () => {
        throw new Error("keychain down");
      },
      keystoreEncrypt: (v) => "yoyfs1|" + v,
      dataDir: "/tmp",
    });
    expect(stats.sealedWithKeychain).toBe(0);
    expect(stats.sealedWithKeystore).toBe(1);
    expect(stats.unsealed).toHaveLength(0);
    expect(cfg.apiKeys[0].key).toBe("yoyfs1|sk-plain");
    expect(cfg.apiKeys[0]._encrypted).toBe(true);

    // both layers throw -> honest unsealed report AND the plaintext is removed from the object that is about to be
    // written (#4364). Re-pinned from "plaintext untouched" — leaving it in place is the launch hole that fix closed.
    cfg = { apiKeys: [{ name: "B", key: "sk-plain2" }] };
    stats = sealSecretsForDisk(cfg, {
      safeStorageAvailable: true,
      safeStorageEncrypt: () => {
        throw new Error("down");
      },
      keystoreEncrypt: () => {
        throw new Error("down");
      },
      dataDir: "/tmp",
    });
    expect(stats.unsealed).toEqual(["apiKeys[0]"]);
    expect(cfg.apiKeys[0].key).toBeUndefined(); // plaintext must never reach disk
    expect(cfg.apiKeys[0]._encrypted).toBe(false);
    expect(cfg.apiKeys[0]._sealedFailed).toBe(true);
  });
});
