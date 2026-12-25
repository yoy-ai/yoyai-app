"use strict";
/**
 * drive-situation (src/drive/) — the single owner for Drive awareness (2026-12-23).
 *
 * Before: the Drive read logic lived inside user-situation-registry.js, so any
 * Drive awareness change meant editing the registry again and again.
 * Now: src/drive/drive-situation.js owns it; the registry is a thin delegate.
 *
 *  1. the owner module reads the sync state and formats the same bounded block
 *  2. invalidate() drops the 60s cache (a fresh sync shows up immediately)
 *  3. the registry delegates — same text, one owner
 *  4. the owner never throws (capture must be pure read, fail-open)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const OWNER = path.join(__dirname, "../../drive/drive-situation.js");
const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const STATE_FILE = "calendar-drive-sync-state.json";

let tmpDir = null;

function freshOwner() {
  delete require.cache[require.resolve(OWNER)];
  const owner = require(OWNER);
  if (typeof owner.invalidate === "function") owner.invalidate();
  return owner;
}

function writeState(files) {
  fs.writeFileSync(path.join(tmpDir, STATE_FILE), JSON.stringify({ files }), "utf8");
}

describe("src/drive/drive-situation — the single owner of Drive awareness", () => {
  const prevDataDir = process.env.YOY_DATA_DIR;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-drive-owner-"));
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

  it("exports the owner API (getDriveSituation + invalidate + cap)", () => {
    const owner = freshOwner();
    expect(typeof owner.getDriveSituation).toBe("function");
    expect(typeof owner.invalidate).toBe("function");
    expect(typeof owner.DRIVE_SITUATION_MAX_ITEMS).toBe("number");
  });

  it("returns '' when no sync state exists (Drive not connected)", () => {
    const owner = freshOwner();
    expect(owner.getDriveSituation()).toBe("");
  });

  it("formats the newest files and invalidate() drops the cache", () => {
    const owner = freshOwner();
    writeState({
      a: { id: "a", name: "Quote-Liteco.pdf", modifiedTime: "2026-12-20T09:00:00.000Z" },
    });
    const first = owner.getDriveSituation();
    expect(first).toContain("Quote-Liteco.pdf");
    // new sync lands — cache must NOT serve the old snapshot after invalidate()
    writeState({
      a: { id: "a", name: "Quote-Liteco.pdf", modifiedTime: "2026-12-20T09:00:00.000Z" },
      b: { id: "b", name: "Invoice-1042.xlsx", modifiedTime: "2026-12-22T18:30:00.000Z" },
    });
    owner.invalidate();
    const second = owner.getDriveSituation();
    expect(second).toContain("Invoice-1042.xlsx");
    expect(second).toContain("(2 cached)");
  });

  it("the registry delegates to the owner (one source of truth)", () => {
    const owner = freshOwner();
    delete require.cache[require.resolve(REG)];
    const reg = require(REG);
    if (typeof reg.invalidate === "function") reg.invalidate();
    writeState({
      a: { id: "a", name: "Site-Photo.jpg", modifiedTime: "2026-12-21T11:00:00.000Z" },
    });
    owner.invalidate();
    expect(reg.getDriveSituation()).toBe(owner.getDriveSituation());
  });

  it("never throws on a corrupt state file (fail-open)", () => {
    const owner = freshOwner();
    fs.writeFileSync(path.join(tmpDir, STATE_FILE), "{ not json", "utf8");
    expect(() => owner.getDriveSituation()).not.toThrow();
    expect(owner.getDriveSituation()).toBe("");
  });
});
