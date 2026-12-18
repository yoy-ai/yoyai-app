// open-log-file-sink-deps.test.js — the diagnostics handler must take its sink dir from `deps`, not from the
// machine's module-level runtime/paths.
//
// WHY (2026-11-24 01:2x, code review of #4517 @ b42bb07d1): after copy-logs was extracted into the pure owner
// src/ipc/log-export.js, `open-log-file` was the remaining handler in src/ipc/workspace-handlers.js that resolves a
// REAL filesystem path from module-level runtime/paths — `const sinkDir = getPath("logs")` at workspace-handlers.js:58
// — while its fixtures inject only `{ WORKSPACE_DIR }`. Measured consequence: registerWorkspaceHandlers(ipcMain,
// {WORKSPACE_DIR: tmp}) then open-log-file() CREATES `{homedir}/Library/Application Support/YOY AI/system/logs/main.log`
// on the machine — a test writing into the live app-data dir. On a machine that already has main.log the write is
// masked (the handler only writes when the file is absent), which is exactly why the defect stayed invisible: the
// assertion in workspace-handlers-ipc-smoke.test.js:52 is wrapped in `if (dataDir)`, so with no YOY_DATA_DIR set it
// asserts nothing at all.
//
// FIX SHAPE (same as copy-logs' deps.logSinkPath, one line): `deps.logSinkDir || getPath("logs")`.
//
// FAILING-FIRST: leg 1 is RED at b42bb07d1 (the handler ignores deps.logSinkDir and answers from the real data dir).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const registerWorkspaceHandlers = require('../../ipc/workspace-handlers');

function mount(deps) {
  const handlers = new Map();
  registerWorkspaceHandlers({ handle: (name, fn) => handlers.set(name, fn) }, deps);
  return handlers;
}

describe('open-log-file sink dir comes from deps (fs isolation)', () => {
  let workspaceDir;
  let sinkDir;
  let fakeHome;
  const savedEnv = {};

  beforeEach(() => {
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openlog-deps-ws-'));
    sinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openlog-deps-sink-'));
    // A fake HOME with no YOY_DATA_DIR proves which path the handler actually derives: with the deps seam honoured
    // nothing is created under HOME; today it is.
    fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'openlog-deps-home-'));
    savedEnv.home = process.env.HOME;
    savedEnv.dataDir = process.env.YOY_DATA_DIR;
    savedEnv.dataRoot = process.env.YOY_DATA_ROOT;
    process.env.HOME = fakeHome;
    delete process.env.YOY_DATA_DIR;
    delete process.env.YOY_DATA_ROOT;
  });

  afterEach(() => {
    if (savedEnv.home === undefined) delete process.env.HOME;
    else process.env.HOME = savedEnv.home;
    if (savedEnv.dataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = savedEnv.dataDir;
    if (savedEnv.dataRoot === undefined) delete process.env.YOY_DATA_ROOT;
    else process.env.YOY_DATA_ROOT = savedEnv.dataRoot;
    for (const d of [workspaceDir, sinkDir, fakeHome]) fs.rmSync(d, { recursive: true, force: true });
  });

  it('creates the log in the injected sink dir and nowhere else', async () => {
    const handlers = mount({ WORKSPACE_DIR: workspaceDir, logSinkDir: sinkDir });
    // Electron is not present under vitest; the handler creates the file BEFORE crossing that boundary, so the
    // rejection is the expected tail of the call — the filesystem effect is what we assert on.
    await expect(handlers.get('open-log-file')()).rejects.toThrow(/electron|openPath/i);

    expect(fs.existsSync(path.join(sinkDir, 'main.log'))).toBe(true);
    const machineSink = path.join(fakeHome, 'Library', 'Application Support', 'YOY AI', 'system', 'logs', 'main.log');
    expect(fs.existsSync(machineSink)).toBe(false);
  });

  it('refuses honestly when the injected sink dir is not writable', async () => {
    const readOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'openlog-deps-ro-'));
    fs.chmodSync(readOnly, 0o500);
    try {
      const handlers = mount({ WORKSPACE_DIR: workspaceDir, logSinkDir: path.join(readOnly, 'logs') });
      const res = await handlers.get('open-log-file')();
      expect(res.success).toBe(false);
      expect(String(res.error)).toMatch(/not writable/i);
    } finally {
      fs.chmodSync(readOnly, 0o700);
      fs.rmSync(readOnly, { recursive: true, force: true });
    }
  });
});
