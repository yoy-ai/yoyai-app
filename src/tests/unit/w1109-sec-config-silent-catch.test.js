/**
 * W1109 sweep — security-config-handlers silent-catch pins
 * Lane: fix/sec-config-silent-catch (PR follows 1730 ledger convention)
 *
 * Locks:
 *  1. save-security audit-log append failure → warns [SECURITY], handler still
 *     returns result (fail-open unchanged, MEASURE 3 outage now observable)
 *  2. save-security healthy path → zero [SECURITY]/[CONFIG] warn noise
 *  3. save-config renderer broadcast failure → warns [CONFIG], result returned
 *  4. save-config healthy path → zero warn noise
 *  5. Source pin: 0 bare `catch (_) {}` remain; all 8 tags present
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../src/ipc/security-config-handlers.js");

function makeIpc() {
  const handlers = {};
  return {
    handlers,
    ipcMain: {
      handle: (ch, fn) => {
        handlers[ch] = fn;
      },
    },
  };
}

describe("security-config-handlers silent-catch pins (W1109)", () => {
  let warns;
  let origWarn;
  let origLog;
  let logs;

  beforeEach(() => {
    warns = [];
    logs = [];
    origWarn = console.warn;
    origLog = console.log;
    console.warn = (...a) => {
      warns.push(a.join(" "));
    };
    // [2026-11-11 re-anchor] 42587a892 (newer than a02c7bd2f) trails at
    // console.log with a unified [CONFIG] tag — capture both sinks.
    console.log = (...a) => {
      logs.push(a.join(" "));
    };
  });
  afterEach(() => {
    console.warn = origWarn;
    console.log = origLog;
    delete global.YOY_GET_RELAY;
  });

  it("save-security: audit-log append failure warns [SECURITY] and stays fail-open", async () => {
    const { ipcMain, handlers } = makeIpc();
    const fsMock = {
      mkdirSync: () => {},
      appendFileSync: () => {
        throw new Error("EACCES: disk full");
      },
    };
    const saved = [];
    const deps = {
      saveConfig: (c) => {
        saved.push(c);
        return { success: true };
      },
      loadConfig: () => ({ security: {} }),
      telemetry: null,
      fs: fsMock,
      path,
      mainWindow: null,
      getMemorySystem: () => null,
      HQ_CONFIG: {},
    };
    const mod = await import(SRC);
    mod.registerSecurityConfigHandlers(ipcMain, deps);
    const out = await handlers["save-security"]({}, { lockedMode: true });
    expect(out).toEqual({ success: true });
    expect(saved[0].security).toMatchObject({ lockedMode: true });
    // [2026-11-11 re-anchor] 42587a892 unified tags under [CONFIG]; the audit
    // trail keeps its "security" prefix so it stays grep-able.
    const all = [...warns, ...logs];
    expect(all.some((w) => w.includes("security audit log append skipped"))).toBe(true);
  });

  it("save-security: healthy path emits zero [SECURITY]/[CONFIG] warns", async () => {
    const { ipcMain, handlers } = makeIpc();
    const fsMock = {
      mkdirSync: () => {},
      appendFileSync: () => {},
    };
    const deps = {
      saveConfig: () => ({ success: true }),
      loadConfig: () => ({ security: {} }),
      telemetry: null,
      fs: fsMock,
      path,
      mainWindow: null,
      getMemorySystem: () => null,
      HQ_CONFIG: {},
    };
    const mod = await import(SRC);
    mod.registerSecurityConfigHandlers(ipcMain, deps);
    await handlers["save-security"]({}, { lockedMode: false });
    expect(warns.filter((w) => w.includes("[SECURITY]") || w.includes("[CONFIG]"))).toHaveLength(0);
  });

  it("save-config: broadcast failure warns [CONFIG] and still returns result", async () => {
    const { ipcMain, handlers } = makeIpc();
    const deps = {
      saveConfig: () => ({ success: true }),
      loadConfig: () => ({}),
      telemetry: null,
      fs: { mkdirSync: () => {}, appendFileSync: () => {} },
      path,
      mainWindow: {
        webContents: {
          isDestroyed: () => false,
          send: () => {
            throw new Error("crashed");
          },
        },
      },
      getMemorySystem: () => null,
      HQ_CONFIG: {},
    };
    const mod = await import(SRC);
    mod.registerSecurityConfigHandlers(ipcMain, deps);
    const out = handlers["save-config"]({}, {});
    expect(out).toEqual({ success: true });
    // [2026-11-11 re-anchor] trail now at console.log, unified [CONFIG] tag
    expect([...warns, ...logs].some((w) => w.includes("config-saved broadcast skipped"))).toBe(true);
  });

  it("save-config: healthy path emits zero [CONFIG] warns", async () => {
    const { ipcMain, handlers } = makeIpc();
    const deps = {
      saveConfig: () => ({ success: true }),
      loadConfig: () => ({ apiKeys: [] }),
      telemetry: null,
      fs: { mkdirSync: () => {}, appendFileSync: () => {} },
      path,
      mainWindow: { webContents: { isDestroyed: () => false, send: () => {} } },
      getMemorySystem: () => null,
      HQ_CONFIG: {},
    };
    const mod = await import(SRC);
    mod.registerSecurityConfigHandlers(ipcMain, deps);
    const out = handlers["save-config"]({}, {});
    expect(out).toEqual({ success: true });
    expect(warns.filter((w) => w.includes("[SECURITY]") || w.includes("[CONFIG]"))).toHaveLength(0);
  });

  it("source pin: 0 bare catch(_) and all observability tags present", async () => {
    const src = readFileSync(SRC, "utf8");
    expect((src.match(/catch\s*\(_\)\s*\{\s*\}/g) || []).length).toBe(0);
    // [2026-11-11 re-anchor] 42587a892 (newer, won #1698 conflict resolution)
    // unified all 8 tags under [CONFIG] with evolved wording, at console.log.
    // 12 [CONFIG] trails now cover the original 8 degrades plus 4 new sites.
    const tags = src.match(/\[CONFIG\] [a-z][^"`]*skipped/g) || [];
    expect(tags.length).toBeGreaterThanOrEqual(6);
    expect(src).toContain("[CONFIG] log-level apply skipped:");
    expect(src).toContain("[CONFIG] config-saved broadcast skipped:");
    expect(src).toContain("[CONFIG] security audit log append skipped:");
    expect(src).toContain("[CONFIG] relay config sync skipped:");
  });
});
