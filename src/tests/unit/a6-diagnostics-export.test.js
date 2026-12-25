// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A6 internal:diagnostics-export — red-first (2026-11-23).
// Ledger row 70 (FAIL): copy-logs answered {success:false} forever because it
// reads WORKSPACE_DIR/logs/yoy.log — a file NO writer ever produces (the real
// MainLogSink writes {dataDir}/system/logs/main.log). And advCopyLogs()
// clipboard'd the error string + toasted success on failure.

const registerWorkspaceHandlers = require('../../ipc/workspace-handlers');
const advSource = fs.readFileSync(new URL('../../renderer/js/advanced-tab.js', import.meta.url), 'utf8');

// electron mocked via Module._load patch (house pattern, workspace-project
// smoke): under vitest's plain node env require("electron") yields only the
// binary path, so clipboard/shell are undefined and the handler would throw
// into the error path instead of exercising the real branch.
const Module = require('module');
const __origLoad = Module._load;
const clipboardWrites = [];
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      clipboard: { writeText: (t) => clipboardWrites.push(t) },
      shell: { openPath: async () => '' },
    };
  }
  return __origLoad.apply(this, arguments);
};

function setup(workspaceDir) {
  const handlers = new Map();
  const ipcMain = { handle: vi.fn((name, fn) => handlers.set(name, fn)) };
  registerWorkspaceHandlers(ipcMain, { WORKSPACE_DIR: workspaceDir });
  return handlers;
}

describe('A6 internal:diagnostics-export', () => {
  let workspaceDir;
  let dataDir;
  let prevDataDir;

  beforeEach(() => {
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoy-ws-diag-'));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoy-data-diag-'));
    prevDataDir = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prevDataDir;
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('copy-logs exports the REAL sink file ({dataDir}/system/logs/main.log), not the zero-writer yoy.log', async () => {
    const sinkDir = path.join(dataDir, 'system', 'logs');
    fs.mkdirSync(sinkDir, { recursive: true });
    const lines = Array.from({ length: 150 }, (_, i) => `line-${i + 1}`);
    fs.writeFileSync(path.join(sinkDir, 'main.log'), lines.join('\n') + '\n');

    const handlers = setup(workspaceDir);
    const res = await handlers.get('copy-logs')();

    expect(res.success).toBe(true);
    // [2026-11-24] 150, not 151. log-export.js:_trimTrailingBlanks drops the empty
    // entry a trailing newline produces, so "150 lines" reports 150 — the old
    // 151 counted a phantom line and was the pre-#4517 shape, not a contract.
    expect(res.lineCount).toBe(150);
    expect(res.content.split('\n')[0]).toBe('line-51'); // LAST 100 of the 150 real lines
    expect(res.content).toContain('line-150');
  });

  it('copy-logs still answers honestly (success:false) when no log exists anywhere', async () => {
    const handlers = setup(workspaceDir);
    const res = await handlers.get('copy-logs')();
    expect(res.success).toBe(false);
    // The failure payload must NOT carry `content` — that field is what the
    // renderer used to clipboard + false-success-toast.
    expect(res.content).toBeUndefined();
  });

  it('legacy WORKSPACE_DIR/logs/yoy.log is still readable when present (back-compat)', async () => {
    fs.mkdirSync(path.join(workspaceDir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'logs', 'yoy.log'), 'legacy-line-1\nlegacy-line-2\n');
    const handlers = setup(workspaceDir);
    const res = await handlers.get('copy-logs')();
    expect(res.success).toBe(true);
    expect(res.content).toContain('legacy-line-2');
  });

  it('renderer must not treat a failure payload as clipboard content (false-success class)', () => {
    // The dishonest shape: `else if (result?.content)` catches the FAILURE
    // payload's error string, clipboards it, and toasts success.
    expect(advSource).not.toMatch(/else if \(result\?\.content\)/);
    // The honest shape: success branch is explicit; every other branch errors.
    expect(advSource).toMatch(/if \(result\?\.success === true\)/);
  });
});
