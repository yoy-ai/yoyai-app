/**
 * [queue row 6.0 / beat 2045] profile-export.js — fs single-owner ratchet.
 *
 * WHY THIS FILE EXISTS: eslint.config.js switches
 * security/detect-non-literal-fs-filename OFF for src/runtime/** (the
 * scope-down that keeps the rule meaningful at input-facing boundaries). That
 * left profile-export.js — a module that ingests a USER-SUPPLIED .yoypk path
 * and writes restored files into the user's data dir — inside the blind spot:
 * 18 raw fs sites with zero lint signal.
 *
 * Those 18 sites now go through src/runtime/util/boundary-fs.js, the repo's
 * single fs owner. The wrappers are byte-identical pass-throughs, so behaviour
 * is unchanged; what changes is that a NEW unintended fs site in this module is
 * visible again (this test goes red) instead of hiding behind the glob.
 *
 * The containment guarantee that makes those paths safe is NOT weakened here:
 * every restore write still resolves through _safeZoneDest() (d33 test owns the
 * escape cases; this file asserts the guard is still wired).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "runtime", "profile-export.js");

describe("[fs-owner] profile-export.js single-owner ratchet", () => {
  const src = fs.readFileSync(FILE, "utf8");

  test("no local fs import remains — every fs call belongs to an owner", () => {
    expect(src).not.toMatch(/require\(["']fs["']\)/);
    expect(src).not.toMatch(/require\(["']node:fs["']\)/);
    const direct = src.match(/\bfs\.[a-zA-Z]+\(/g) || [];
    expect(direct).toEqual([]);
  });

  test("fs IO is imported from the single owner", () => {
    expect(src).toContain('require("./util/boundary-fs")');
    expect(src).toMatch(/bfs\.(existsSync|readdirSync|statSync|readFileSync|writeFileSync|mkdirSync)\(/);
  });

  test("containment guard is still applied to every restore write", () => {
    expect(src).toContain("function _safeZoneDest");
    expect(src).toContain('_safeZoneDest(dd, "profile", rel)');
    expect(src).toContain('_safeZoneDest(dd, "workspace", rel)');
    // The pre-D33 shape must not come back.
    expect(src).not.toMatch(/path\.join\(dd, "profile", rel\)/);
  });

  test("no eslint-disable was added to dodge the rule", () => {
    expect(src).not.toMatch(/eslint-disable.*detect-non-literal-fs-filename/);
  });
});

describe("[fs-owner] profile-export.js behaviour on a real temp data dir", () => {
  let dataDir;
  const { exportProfile, importPackage } = require(FILE);

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-export-beat2045-"));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test("export -> import roundtrip restores a profile file byte-identically", async () => {
    const memDir = path.join(dataDir, "profile", "memories");
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(memDir, "facts.md"), "owner-conversion");

    const outPath = path.join(dataDir, "pkg.yoypk");
    const exported = await exportProfile({ dataDir, destPath: outPath });
    expect(exported.success).toBe(true);
    expect(fs.existsSync(outPath)).toBe(true);

    fs.rmSync(memDir, { recursive: true, force: true });
    const imported = await importPackage(outPath, { dataDir });
    expect(imported.success).toBe(true);
    expect(fs.readFileSync(path.join(memDir, "facts.md"), "utf8")).toBe("owner-conversion");
  });

  test("an entry that escapes its zone is skipped, not written", async () => {
    // Hand-build one local header for profile/../system/config.json (crc 0 so
    // the CRC gate stays out of the way, exactly like d33's builder).
    const name = "profile/../system/config.json";
    const data = Buffer.from("pwned");
    const nameBuf = Buffer.from(name, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6);
    h.writeUInt16LE(0, 8);
    h.writeUInt32LE(0, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    h.writeUInt16LE(0, 28);
    const pkg = path.join(dataDir, "evil.yoypk");
    fs.writeFileSync(pkg, Buffer.concat([h, nameBuf, data]));

    const res = await importPackage(pkg, { dataDir });
    expect(res.success).toBe(true);
    expect(res.restoredCount).toBe(0);
    expect(fs.existsSync(path.join(dataDir, "system", "config.json"))).toBe(false);
  });
});
