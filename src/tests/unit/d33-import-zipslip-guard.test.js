/**
 * D33-F001 — importPackage zip-slip: entry names are joined to the data dir
 * with NO containment check.
 *
 * src/runtime/profile-export.js `importPackage()` reads each zip local header
 * and then does, verbatim:
 *
 *   const rel = name.slice("profile/".length);
 *   const dest = path.join(dd, "profile", rel);
 *   fs.mkdirSync(path.dirname(dest), { recursive: true });
 *   fs.writeFileSync(dest, data);
 *
 * `name` comes straight out of the package, and path.join() normalises ".."
 * segments — so an entry named `profile/../system/config.json` resolves to
 * `<dd>/system/config.json` and is written. That breaks the module's own
 * documented contract, quoted at importPackage:
 *
 *   "Safe: only restores known zones, never system/"
 *
 * Card D33 acceptance: "備份、匯出匯入及刪除" — an import must not escape its
 * zone, and must never touch system/ (the zone that holds encrypted secrets).
 * Reachable: src/ipc/backup-handlers.js calls profileExport.importPackage()
 * with a user-supplied packagePath.
 *
 * Fail-first: the "escapes" cases are RED before the guard is added.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "..", "..", "..");
const MODULE_PATH = path.join(SRC, "src", "runtime", "profile-export.js");
const { importPackage } = require(MODULE_PATH);
const MODULE_SRC = fs.readFileSync(MODULE_PATH, "utf8");

// ── Minimal ZIP local-header builder (importPackage ignores CRC/EOCD) ────────
function localEntry(name, data) {
  const nameBuf = Buffer.from(name, "utf8");
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); // sig
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(0x0800, 6); // utf-8 flag
  h.writeUInt16LE(0, 8); // store
  h.writeUInt16LE(0, 10);
  h.writeUInt16LE(0, 12);
  h.writeUInt32LE(0, 14); // crc — not validated on import
  h.writeUInt32LE(data.length, 18); // compressed size
  h.writeUInt32LE(data.length, 22); // uncompressed size
  h.writeUInt16LE(nameBuf.length, 26);
  h.writeUInt16LE(0, 28);
  return Buffer.concat([h, nameBuf, data]);
}
function buildPackage(entries) {
  return Buffer.concat(entries.map((e) => localEntry(e.name, e.data)));
}
function manifestEntry() {
  return {
    name: "MANIFEST.json",
    data: Buffer.from(
      JSON.stringify({ magic: "YOYPK", kind: "profile", version: 1 }),
    ),
  };
}

let tmpRoot;
beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-d33-"));
});
afterEach(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("D33-F001 — importPackage containment guard (no zip-slip)", () => {
  it("never writes OUTSIDE the data dir for an entry name containing '..'", async () => {
    const dd = path.join(tmpRoot, "data");
    const escaped = path.join(tmpRoot, "pwned-escaped.txt");
    const pkg = path.join(tmpRoot, "evil.yoypk");
    fs.writeFileSync(
      pkg,
      buildPackage([
        manifestEntry(),
        {
          name: "profile/../../pwned-escaped.txt",
          data: Buffer.from("PWNED"),
        },
      ]),
    );

    await importPackage(pkg, { dataDir: dd });

    expect(
      fs.existsSync(escaped),
      "a '..' entry must never escape the target data dir",
    ).toBe(false);
  });

  it("never writes into system/ (the encrypted-secrets zone)", async () => {
    const dd = path.join(tmpRoot, "data");
    const pkg = path.join(tmpRoot, "steal.yoypk");
    fs.writeFileSync(
      pkg,
      buildPackage([
        manifestEntry(),
        {
          name: "profile/../system/config.json",
          data: Buffer.from('{"apiKeys":[]}'),
        },
      ]),
    );

    await importPackage(pkg, { dataDir: dd });

    expect(
      fs.existsSync(path.join(dd, "system", "config.json")),
      "importPackage's documented contract is 'never system/'",
    ).toBe(false);
  });

  it("still restores legitimate in-zone entries (guard must not break import)", async () => {
    const dd = path.join(tmpRoot, "data");
    const pkg = path.join(tmpRoot, "good.yoypk");
    fs.writeFileSync(
      pkg,
      buildPackage([
        manifestEntry(),
        { name: "profile/memories/facts.md", data: Buffer.from("hello") },
        { name: "profile/knowledge/k1.txt", data: Buffer.from("k") },
      ]),
    );

    const res = await importPackage(pkg, { dataDir: dd });

    expect(res.success).toBe(true);
    expect(fs.readFileSync(path.join(dd, "profile", "memories", "facts.md"), "utf8")).toBe("hello");
    expect(fs.readFileSync(path.join(dd, "profile", "knowledge", "k1.txt"), "utf8")).toBe("k");
  });

  it("source guard: importPackage applies a containment check before writing", () => {
    const start = MODULE_SRC.indexOf("async function importPackage");
    expect(start, "importPackage must exist").toBeGreaterThan(-1);
    const body = MODULE_SRC.slice(start, start + 2200);

    // importPackage must route EVERY write through the containment helper.
    expect(
      /_safeZoneDest\s*\(/.test(body),
      "importPackage must route writes through a containment helper",
    ).toBe(true);

    // The helper must reject ".." AND verify resolved containment (resolve+sep).
    const hStart = MODULE_SRC.indexOf("function _safeZoneDest");
    expect(hStart, "containment helper must exist").toBeGreaterThan(-1);
    const helper = MODULE_SRC.slice(hStart, hStart + 900);
    expect(/\.\./.test(helper), "helper must reject '..'").toBe(true);
    expect(/path\.resolve\(/.test(helper), "helper must resolve the path").toBe(true);
    expect(
      /startsWith\([\s\S]{0,60}sep/.test(helper),
      "helper must compare with a separator-aware containment check",
    ).toBe(true);
  });
});
