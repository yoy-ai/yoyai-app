// a6 — reliability:readonly-datadir — boot must fail VISIBLY, never hang silently.
// Ledger row69 verdict: fresh-root chmod555 → process alive 6min, NO window, NO
// error dialog — raw EACCES thrown out of setupPaths() kills boot silently.
// Red-first contract: a hostile (EACCES) fs must produce a distinctive
// ReadOnlyDataDirError carrying the data dir + an actionable console log,
// so the failure is diagnosable and the app fails fast instead of hanging.
const path = require("path");
const fs = require("fs");
const os = require("os");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const PART = path.join(ROOT, "src", "setup-paths.js");

function makeCtx(tmpRoot, hostile) {
  const DATA_DIR = path.join(tmpRoot, "data");
  const calls = { initWorkspace: 0 };
  return {
    DATA_DIR,
    CONFIG_FILE: path.join(DATA_DIR, "system", "config.json"),
    MEMORY_DIR: path.join(DATA_DIR, "profile", "memory-context"),
    configCtx: {},
    loadConfig: () => ({}),
    saveConfig: () => {},
    migrateAppDataIfNeeded: () => {},
    initWorkspace: () => {
      calls.initWorkspace++;
    },
    cleanupOldMedia: () => {},
    HQ_CONFIG: null,
    app: { getPath: () => DATA_DIR, getAppPath: () => tmpRoot },
    fs: hostile
      ? {
          existsSync: () => false,
          mkdirSync: (p) => {
            const e = new Error(`EACCES: permission denied, mkdir '${p}'`);
            e.code = "EACCES";
            throw e;
          },
          copyFileSync: () => {},
          writeFileSync: () => {},
        }
      : fs,
    path,
    calls,
  };
}

describe("A6 reliability:readonly-datadir", () => {
  it("RED-FIRST: EACCES data dir → distinctive ReadOnlyDataDirError + actionable log (not a raw crash)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a6rod-"));
    const ctx = makeCtx(tmp, true);
    const errs = [];
    const origErr = console.error;
    console.error = (...a) => errs.push(a.join(" "));
    let threw = null;
    try {
      require(PART)(ctx).setupPaths();
    } catch (e) {
      threw = e;
    } finally {
      console.error = origErr;
    }
    expect(threw).toBeTruthy();
    expect(threw.name).toBe("ReadOnlyDataDirError"); // red today: raw EACCES propagates
    expect(threw.message).toContain(ctx.DATA_DIR);
    expect(errs.join("\n")).toMatch(/read-only|EACCES/i);
  });

  it("GREEN-PATH: writable data dir still boots — initWorkspace reached, no throw", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a6rod-ok-"));
    const ctx = makeCtx(tmp, false);
    expect(() => require(PART)(ctx).setupPaths()).not.toThrow();
    expect(ctx.calls.initWorkspace).toBe(1);
  });
});
