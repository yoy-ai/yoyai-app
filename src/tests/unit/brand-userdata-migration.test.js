// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * brand-userdata-migration — pins the data-loss guard for the YOYAI / YOY AI AGENT -> YOY AI rename.
 *
 * The dangerous failure mode this prevents: app.setName('YOY AI') changes the macOS
 * userData folder, so without migration an upgraded install boots into an empty
 * data root and the user "loses" memory/topics/settings while the bytes sit
 * orphaned on disk. These tests run entirely on tmp dirs — no real userData touched.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const migrate = require("../../main/brand-userdata-migration.js");

function fakeApp() {
  return {
    _userData: null,
    setPath(name, p) {
      if (name === "userData") this._userData = p;
    },
  };
}

let root;
let app;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-brand-mig-"));
  app = fakeApp();
});

afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

describe("brand-userdata-migration", () => {
  it("M1: renames legacy 'YOYAI' -> 'YOY AI' and keeps the files inside", () => {
    const legacy = path.join(root, "YOYAI");
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, "config.json"), '{"keep":"me"}');

    const r = migrate(app, { platform: "darwin", supportDir: root });

    expect(r.migrated).toBe(true);
    expect(fs.existsSync(legacy)).toBe(false);
    const moved = path.join(root, "YOY AI", "config.json");
    expect(fs.existsSync(moved)).toBe(true);
    expect(fs.readFileSync(moved, "utf8")).toBe('{"keep":"me"}');
    // No forced setPath: the default (canonical) path is already correct.
    expect(app._userData).toBe(null);
  });

  it("M2: legacy 'YOY AI AGENT' is also rescued", () => {
    const legacy = path.join(root, "YOY AI AGENT");
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, "topics.json"), "[]");

    const r = migrate(app, { platform: "darwin", supportDir: root });

    expect(r.migrated).toBe(true);
    expect(fs.existsSync(path.join(root, "YOY AI", "topics.json"))).toBe(true);
  });

  it("M3: fresh install (no legacy, no new) does nothing", () => {
    const r = migrate(app, { platform: "darwin", supportDir: root });
    expect(r.migrated).toBe(false);
    expect(r.reason).toBe("no-legacy");
    expect(app._userData).toBe(null);
  });

  it("M4: already migrated (new dir exists) is a no-op — never re-renames", () => {
    const next = path.join(root, "YOY AI");
    const legacy = path.join(root, "YOYAI");
    fs.mkdirSync(next, { recursive: true });
    fs.writeFileSync(path.join(next, "config.json"), '{"new":true}');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, "config.json"), '{"stale":true}');

    const r = migrate(app, { platform: "darwin", supportDir: root });

    expect(r.migrated).toBe(true);
    // The live folder wins; the stale legacy folder is left untouched, not merged in.
    expect(fs.readFileSync(path.join(next, "config.json"), "utf8")).toBe('{"new":true}');
    expect(fs.existsSync(legacy)).toBe(true);
  });

  it("M5: rename blocked -> falls back to the LEGACY dir instead of an empty root", () => {
    const legacy = path.join(root, "YOYAI");
    fs.mkdirSync(legacy, { recursive: true });

    const realRename = fs.renameSync;
    fs.renameSync = () => {
      throw Object.assign(new Error("EBUSY: locked"), { code: "EBUSY" });
    };
    let r;
    try {
      r = migrate(app, { platform: "darwin", supportDir: root });
    } finally {
      fs.renameSync = realRename;
    }

    expect(r.migrated).toBe(false);
    expect(r.reason).toBe("renamed-blocked-kept-legacy");
    expect(app._userData).toBe(legacy);
  });

  it("M6: non-darwin is a no-op (Windows standard build pins C:\\YOY itself)", () => {
    fs.mkdirSync(path.join(root, "YOYAI"), { recursive: true });
    const r = migrate(app, { platform: "win32", supportDir: root });
    expect(r.migrated).toBe(false);
    expect(r.reason).toBe("not-darwin");
    expect(app._userData).toBe(null);
  });

  it("M7: never throws when the support dir is unreadable", () => {
    const r = migrate(app, { platform: "darwin", supportDir: path.join(root, "nope", "deeper") });
    expect(r.migrated).toBe(false);
  });

  it("M8: canonical + legacy name lists stay in sync with the app brand", () => {
    expect(migrate.CANONICAL_NAME).toBe("YOY AI");
    expect(migrate.LEGACY_NAMES).toContain("YOYAI");
    const mainSrc = fs.readFileSync(path.join(__dirname, "../../main.js"), "utf8");
    expect(mainSrc).toContain('"YOY AI"');
  });
});
