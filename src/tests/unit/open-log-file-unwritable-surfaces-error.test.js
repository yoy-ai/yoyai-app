// open-log-file-unwritable-surfaces-error.test.js — the diagnostics button must never answer with a file nothing writes.
//
// WHY (2026-11-23 15:0x, code review of #4476): #4476 stopped MANUFACTURING workspace/logs/yoy.log on failure, but it
// still OPENED it whenever the file merely existed ("back-compat"). That branch is the same defect with one more
// condition, because yoy.log only ever exists as the artifact of the old bug: `grep -rn "yoy.log" src/` shows readers
// plus the old catch that created it empty — NO writer in the app produces it. So on any install that ever ran the old
// code the file is present AND empty, and a read-only data dir again handed the user a blank log with {success:true}
// and no error — the exact symptom #4436 fixed (row: error-branch replay).
//
// Pinned here, through the REAL handler (electron stubbed, real fs, real atomic-write):
//   1. read-only data dir + a legacy yoy.log present -> success:false, error names the folder, NOTHING is opened
//   2. read-only data dir + no legacy file           -> success:false and no file is manufactured anywhere
//   3. writable data dir                             -> success:true and the REAL sink main.log is what opens
//   4. shell.openPath reports a failure              -> success:false (a failed open is not a success)
//
// RED on 34813fe14: case 1 returned {success:true} and opened <workspace>/logs/yoy.log.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const require = createRequire(import.meta.url);
const Module = require("node:module");

const HANDLERS_PATH = require.resolve("../../ipc/workspace-handlers.js");
const registerWorkspaceHandlers = require(HANDLERS_PATH);

let dataDir;
let wsDir;
let opened;
let openResult;
let origLoad;

function makeHarness() {
  const handlers = new Map();
  return {
    handlers,
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      on: () => {
        throw new Error("unexpected ipcMain.on registration");
      },
    },
  };
}

function registerAll() {
  const h = makeHarness();
  registerWorkspaceHandlers(h.ipcMain, { WORKSPACE_DIR: wsDir });
  return h.handlers;
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "openlog-data-"));
  wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "openlog-ws-"));
  opened = [];
  openResult = ""; // Electron resolves with "" on a successful open
  process.env.YOY_DATA_DIR = dataDir;

  origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return {
        shell: {
          openPath: async (p) => {
            opened.push(p);
            return openResult;
          },
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };
});

afterEach(() => {
  Module._load = origLoad;
  delete process.env.YOY_DATA_DIR;
  try {
    fs.chmodSync(dataDir, 0o755);
  } catch {
    /* already removable */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(wsDir, { recursive: true, force: true });
});

describe("open-log-file on an unwritable data dir", () => {
  it("refuses with the reason and opens NO legacy yoy.log, even when that file exists", async () => {
    // A real existing install: the pre-#4476 catch already manufactured an empty workspace/logs/yoy.log.
    const legacyPath = path.join(wsDir, "logs", "yoy.log");
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, "");

    const handlers = registerAll();
    fs.chmodSync(dataDir, 0o555); // data dir not writable

    const res = await handlers.get("open-log-file")();

    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error).toMatch(/not writable|EACCES|permission/i);
    expect(res.error).toContain(path.join(dataDir, "system", "logs"));
    // the whole point: nothing was opened, and in particular not the zero-writer legacy file
    expect(opened).toEqual([]);
    expect(opened.some((p) => String(p).endsWith("yoy.log"))).toBe(false);
  });

  it("refuses and manufactures no file anywhere when no legacy log exists", async () => {
    const handlers = registerAll();
    fs.chmodSync(dataDir, 0o555);

    const res = await handlers.get("open-log-file")();

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/no log file was created/i);
    expect(opened).toEqual([]);
    expect(fs.existsSync(path.join(wsDir, "logs", "yoy.log"))).toBe(false);
  });

  it("opens the REAL sink and reports success when the data dir is writable", async () => {
    const handlers = registerAll();

    const res = await handlers.get("open-log-file")();

    const sink = path.join(dataDir, "system", "logs", "main.log");
    expect(res.success).toBe(true);
    expect(opened).toEqual([sink]);
    expect(fs.existsSync(sink)).toBe(true);
  });

  it("reports failure when the shell cannot open the file", async () => {
    const handlers = registerAll();
    openResult = "Failed to open path"; // Electron's openPath RESOLVES with an error string

    const res = await handlers.get("open-log-file")();

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Failed to open path/);
  });
});
