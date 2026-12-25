"use strict";
/**
 * user-situation-registry — DRIVE situation read (2026-12-23).
 *
 * Before: the registry carried email + calendar situation but never Drive, so
 * "what files did the user just touch?" was invisible to the prompt. The Drive
 * incremental sync (calendar-drive-sync.js) already caches up to 1000 files in
 * <dataDir>/calendar-drive-sync-state.json — this pins the read-only bridge.
 *
 *  1. getDriveSituation() returns "" when there is no sync state file
 *  2. formats the most recently modified files (sorted desc, capped)
 *  3. fails OPEN when the state file is corrupt JSON (never throws)
 *  4. getSnapshot() carries the drive key
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const STATE_FILE = "calendar-drive-sync-state.json";

let tmpDir = null;

function freshRegistry() {
  delete require.cache[require.resolve(REG)];
  const reg = require(REG);
  // Jest's module registry does not rebuild on require.cache delete, so reset
  // the module-level caches explicitly before each scenario.
  if (typeof reg.invalidate === "function") reg.invalidate();
  return reg;
}

function writeState(files) {
  fs.writeFileSync(path.join(tmpDir, STATE_FILE), JSON.stringify({ files }), "utf8");
}

describe("user-situation-registry — drive situation", () => {
  const prevDataDir = process.env.YOY_DATA_DIR;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usr-drive-"));
    process.env.YOY_DATA_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prevDataDir;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
    tmpDir = null;
  });

  it("returns empty string when there is no sync state file", () => {
    const reg = freshRegistry();
    expect(typeof reg.getDriveSituation).toBe("function");
    expect(reg.getDriveSituation()).toBe("");
  });

  it("formats the most recently modified files, newest first", () => {
    const reg = freshRegistry();
    writeState({
      a: { id: "a", name: "Quote-Liteco.pdf", modifiedTime: "2026-12-20T09:00:00.000Z" },
      b: { id: "b", name: "Invoice-1042.xlsx", modifiedTime: "2026-12-22T18:30:00.000Z" },
      c: { id: "c", name: "Site-Photo.jpg", modifiedTime: "2026-12-21T11:00:00.000Z" },
    });
    const out = reg.getDriveSituation();
    expect(out).toContain("Drive files recently changed (3 cached)");
    expect(out.indexOf("Invoice-1042.xlsx")).toBeLessThan(out.indexOf("Site-Photo.jpg"));
    expect(out).toContain("Invoice-1042.xlsx (2026-12-22)");
  });

  it("caps the number of files shown", () => {
    const reg = freshRegistry();
    const files = {};
    for (let i = 0; i < 9; i++) {
      files["f" + i] = { id: "f" + i, name: "file-" + i + ".pdf", modifiedTime: "2026-12-1" + i + "T00:00:00.000Z" };
    }
    writeState(files);
    const out = reg.getDriveSituation();
    const shown = out.split("\n").filter((l) => l.startsWith("• ")).length;
    expect(shown).toBe(reg.DRIVE_SITUATION_MAX_ITEMS);
    expect(out).toContain("(9 cached)");
  });

  it("fails OPEN when the state file is corrupt JSON", () => {
    const reg = freshRegistry();
    fs.writeFileSync(path.join(tmpDir, STATE_FILE), "{ not json", "utf8");
    expect(() => reg.getDriveSituation()).not.toThrow();
    expect(reg.getDriveSituation()).toBe("");
  });
});
