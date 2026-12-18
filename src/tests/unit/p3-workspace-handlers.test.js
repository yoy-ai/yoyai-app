import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const handlerSource = fs.readFileSync(new URL('../../ipc/workspace-handlers.js', import.meta.url), 'utf8');
const registerWorkspaceHandlers = require('../../ipc/workspace-handlers');

function setup(workspaceDir) {
  const handlers = new Map();
  const ipcMain = { handle: vi.fn((name, fn) => handlers.set(name, fn)) };
  registerWorkspaceHandlers(ipcMain, { WORKSPACE_DIR: workspaceDir });
  return { handlers, ipcMain };
}

describe('P3 workspace IPC handlers', () => {
  let workspaceDir;
  let dataDir;
  let prevDataDir;

  beforeEach(() => {
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoy-workspace-smoke-'));
    // [A6 diagnostics-export 2026-11-23] open-log-file/copy-logs now target the
    // REAL sink under {dataDir}/system/logs/main.log — isolate YOY_DATA_DIR so
    // tests never touch the machine's real app-data dir.
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoy-data-p3-'));
    prevDataDir = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prevDataDir;
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('registers the six workspace and scheduler channels', () => {
    const { handlers } = setup(workspaceDir);
    // [T2-BZ 2026-11-16] list-support-agents added for the Team panel (read-only). Pinned here so a
    // new channel is a deliberate act, not a silent surface increase.
    expect([...handlers.keys()]).toEqual([
      'open-data-path', 'open-log-file', 'copy-logs', 'get-data-path',
      'list-support-agents', 'list-scheduled-tasks', 'unschedule-task',
    ]);
  });

  it('returns the configured workspace path without mutation', () => {
    const { handlers } = setup(workspaceDir);
    expect(handlers.get('get-data-path')()).toBe(workspaceDir);
  });

  it('creates the log directory and file before opening it', async () => {
    const { handlers } = setup(workspaceDir);
    await expect(handlers.get('open-log-file')()).rejects.toThrow(/electron|openPath/i);
    // [A6 diagnostics-export 2026-11-23] open-log-file now targets the REAL
    // sink ({dataDir}/system/logs/main.log), not the zero-writer yoy.log.
    const logFile = path.join(dataDir, 'system', 'logs', 'main.log');
    expect(fs.existsSync(logFile)).toBe(true);
  });

  it('returns a stable missing-log result without invoking Electron', async () => {
    const { handlers } = setup(workspaceDir);
    await expect(handlers.get('copy-logs')()).resolves.toEqual({
      success: false,
      error: 'No log file found',
    });
  });

  it('keeps log trimming and clipboard/open-path calls in the production contract', () => {
    // [2026-11-23 OPS p3-copy-logs-fixture-fs-mismatch] the last-100 window moved into the pure owner src/ipc/log-export.js
    // so it can be driven without the real data dir; assert it there instead of grepping the handler for it.
    const ownerSource = fs.readFileSync(new URL('../../ipc/log-export.js', import.meta.url), 'utf8');
    expect(ownerSource).toContain('all.slice(-100)');
    expect(handlerSource).toContain('clipboard.writeText(last100)');
    expect(handlerSource).toContain('shell.openPath(WORKSPACE_DIR)');
    expect(handlerSource).toContain('shell.openPath(logFile)');
  });

  it('does not throw when scheduler dependency is unavailable', async () => {
    const { handlers } = setup(workspaceDir);
    await expect(handlers.get('list-scheduled-tasks')()).resolves.toEqual([]);
    await expect(handlers.get('unschedule-task')({}, { jobId: 'missing' })).resolves.toEqual(
      expect.objectContaining({ success: false }),
    );
  });
});
