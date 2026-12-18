// a6-backup-restore-roundtrip.test.js — [2026-11-23] A6 internal:backup-restore-roundtrip
//
// WHY THIS EXISTS — ledger row 83 (A6 internal:backup-restore-roundtrip) was
// BLOCKED on 2026-11-22 00:34: the E2E fresh-root harness (CDP 9402) verified
// the UI surface completely, but the native save/open dialogs could not be
// automated headlessly (background nohup rig takes no keyboard focus). The
// BLOCKED evidence itself prescribed the unlock: "a fixture overriding
// dialog.showSaveDialog/showOpenDialog". This file is that fixture.
//
// WHAT THIS MEASURES (the real journey, main-process side, real fs):
//   1. create-backup writes a complete backup tree (config + legacy memory +
//      dci-memory + daily-logs + dci-corpus) to the dialog-chosen path
//   2. the cancel path refuses honestly ({success:false, "No location selected"})
//   3. after simulated data loss (files deleted / config corrupted),
//      restore-backup rebuilds every leg BYTE-IDENTICAL from the backup
//   4. create-backup stamps config.lastBackup through saveConfig
//
// HERMETIC CONTRACT — C181 double-mock idiom (see whenready-tray.test.js):
// vi.mock('electron') covers the vite module graph; a native require.cache
// pre-seed covers the lazy require('electron') INSIDE backup-handlers.js and
// dci-index.js (both bypass the vitest registry). Both layers point at the ONE
// hoisted stub. YOY_DATA_DIR env isolates dci-index into a per-test sandbox
// (env resolves AFTER the electron probe — the stub has no app, so it falls
// through). No real Electron, no real dialogs, no network.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const h = vi.hoisted(() => {
  const state = {
    showSaveDialog: (...a) => state.saveRet,
    showOpenDialog: (...a) => state.openRet,
    saveRet: { canceled: true },
    openRet: { canceled: true },
  };
  return { electron: { dialog: state }, state };
});

vi.mock("electron", () => h.electron);

// Native require.cache pre-seed — MUST precede every require of production
// modules that pull electron (backup-handlers destructures dialog at load).
const nativeReq = createRequire(import.meta.url);
const electronPath = nativeReq.resolve("electron");
nativeReq.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: h.electron,
};

const SB = fs.mkdtempSync(path.join(os.tmpdir(), "a6-brr-"));
const DATA_DIR = path.join(SB, "data");
const DCI_ROOT = path.join(DATA_DIR, "profile", "memories", "dci");
const DAILY_DIR = path.join(DATA_DIR, "profile", "memories", "daily");
const CORPUS_DIR = path.join(DATA_DIR, "profile", "memories", "dci-corpus");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const MEMORY_DIR = path.join(DATA_DIR, "memories");
const BACKUP_ROOT = path.join(SB, "backup-root");

// Must be set BEFORE the first require of dci-index.js (its _initDciRoot()
// runs at module load and caches DCI_ROOT from this env).
process.env.YOY_DATA_DIR = DATA_DIR;

const SEED = {
  config: JSON.stringify({ userName: "Boss", theme: "dark", aiName: "David" }, null, 2),
  legacy: "legacy memory marker a6-brr",
  facts: JSON.stringify({ fact: "roundtrip-proof-facts" }),
  longTerm: "long-term marker a6-brr",
  daily: "daily log marker 2026-11-23",
  corpus: "corpus marker a6-brr",
};

function seedProfile() {
  fs.mkdirSync(path.join(DCI_ROOT, "facts"), { recursive: true });
  fs.mkdirSync(path.join(DCI_ROOT, "long-term"), { recursive: true });
  fs.mkdirSync(DAILY_DIR, { recursive: true });
  fs.mkdirSync(CORPUS_DIR, { recursive: true });
  fs.mkdirSync(MEMORY_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, SEED.config);
  fs.writeFileSync(path.join(MEMORY_DIR, "legacy-note.md"), SEED.legacy);
  fs.writeFileSync(path.join(DCI_ROOT, "facts", "important.json"), SEED.facts);
  fs.writeFileSync(path.join(DCI_ROOT, "long-term", "relationship.md"), SEED.longTerm);
  fs.writeFileSync(path.join(DAILY_DIR, "2026-11-23.md"), SEED.daily);
  fs.writeFileSync(path.join(CORPUS_DIR, "corpus.txt"), SEED.corpus);
}

/** Simulate the disaster the journey cares about: user data destroyed. */
function destroyProfile() {
  fs.writeFileSync(CONFIG_FILE, '{"corrupted": true}');
  fs.rmSync(path.join(DCI_ROOT, "facts", "important.json"));
  fs.rmSync(path.join(DAILY_DIR, "2026-11-23.md"));
  fs.rmSync(path.join(MEMORY_DIR, "legacy-note.md"));
}

const savedConfigs = [];

const { registerBackupHandlers } = require("../../ipc/backup-handlers");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

function makeDeps() {
  let config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  return {
    mainWindow: {},
    CONFIG_FILE,
    MEMORY_DIR,
    DATA_DIR,
    getDATA_DIR: () => DATA_DIR,
    getPath: (kind, dataDir) => path.join(dataDir, kind),
    loadConfig: () => config,
    saveConfig: (c) => {
      config = c;
      savedConfigs.push(JSON.parse(JSON.stringify(c)));
    },
    routineAgent: {},
  };
}

let ipc;
beforeEach(() => {
  h.state.saveRet = { canceled: true };
  h.state.openRet = { canceled: true };
  seedProfile(); // makeDeps reads CONFIG_FILE — sandbox must exist first
  ipc = makeIpc();
  registerBackupHandlers(ipc, makeDeps());
});

afterAll(() => {
  fs.rmSync(SB, { recursive: true, force: true });
  delete process.env.YOY_DATA_DIR;
});

describe("A6 internal:backup-restore-roundtrip (fixture-driven, real fs)", () => {
  it("create-backup writes the complete backup tree to the dialog path", async () => {
    h.state.saveRet = { canceled: false, filePath: BACKUP_ROOT };

    const res = await call(ipc, "create-backup", {});

    expect(res.success).toBe(true);
    expect(res.backupPath).toBe(BACKUP_ROOT);
    // Every leg of the backup tree exists, byte-identical
    expect(fs.readFileSync(path.join(BACKUP_ROOT, "config.json"), "utf8")).toBe(SEED.config);
    expect(fs.readFileSync(path.join(BACKUP_ROOT, "memory", "legacy-note.md"), "utf8")).toBe(SEED.legacy);
    expect(fs.readFileSync(path.join(BACKUP_ROOT, "dci-memory", "facts", "important.json"), "utf8")).toBe(SEED.facts);
    expect(fs.readFileSync(path.join(BACKUP_ROOT, "dci-memory", "long-term", "relationship.md"), "utf8")).toBe(SEED.longTerm);
    expect(fs.readFileSync(path.join(BACKUP_ROOT, "daily-logs", "2026-11-23.md"), "utf8")).toBe(SEED.daily);
    expect(fs.readFileSync(path.join(BACKUP_ROOT, "dci-corpus", "corpus.txt"), "utf8")).toBe(SEED.corpus);
    // lastBackup stamp went through saveConfig
    const last = savedConfigs[savedConfigs.length - 1];
    expect(typeof last.lastBackup).toBe("string");
    expect(new Date(last.lastBackup).toString()).not.toBe("Invalid Date");
  });

  it("cancel path refuses honestly instead of hanging or half-writing", async () => {
    h.state.saveRet = { canceled: true, filePath: undefined };
    fs.rmSync(BACKUP_ROOT, { recursive: true, force: true }); // isolate from prior test

    const res = await call(ipc, "create-backup", {});

    expect(res.success).toBe(false);
    expect(res.error).toBe("No location selected");
    expect(fs.existsSync(BACKUP_ROOT)).toBe(false);
  });

  it("restore-backup rebuilds every leg byte-identical after data loss", async () => {
    h.state.saveRet = { canceled: false, filePath: BACKUP_ROOT };
    await call(ipc, "create-backup", {});

    // The disaster: originals destroyed
    destroyProfile();
    expect(fs.existsSync(path.join(DCI_ROOT, "facts", "important.json"))).toBe(false);

    h.state.openRet = { canceled: false, filePaths: [BACKUP_ROOT] };
    const res = await call(ipc, "restore-backup", {});

    expect(res.success).toBe(true);
    // config restored byte-identical (not the corrupted blob)
    expect(fs.readFileSync(CONFIG_FILE, "utf8")).toBe(SEED.config);
    // legacy memory restored
    expect(fs.readFileSync(path.join(MEMORY_DIR, "legacy-note.md"), "utf8")).toBe(SEED.legacy);
    // dci restored
    expect(fs.readFileSync(path.join(DCI_ROOT, "facts", "important.json"), "utf8")).toBe(SEED.facts);
    expect(fs.readFileSync(path.join(DCI_ROOT, "long-term", "relationship.md"), "utf8")).toBe(SEED.longTerm);
    // daily logs restored
    expect(fs.readFileSync(path.join(DAILY_DIR, "2026-11-23.md"), "utf8")).toBe(SEED.daily);
    // corpus restored
    expect(fs.readFileSync(path.join(CORPUS_DIR, "corpus.txt"), "utf8")).toBe(SEED.corpus);
  });

  it("restore cancel path refuses honestly", async () => {
    h.state.openRet = { canceled: true, filePaths: [] };
    const res = await call(ipc, "restore-backup", {});
    expect(res.success).toBe(false);
    expect(res.error).toBe("No folder selected");
  });
});
