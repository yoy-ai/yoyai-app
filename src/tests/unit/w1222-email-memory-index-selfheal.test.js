/**
 * Regression pins — email-memory index self-heal (2026-12-22, GraceRoy).
 *
 * WHY (audited 2026-12-22 on the live GraceRoy instance):
 *   _reindexAfterSync() called EmailMemory.buildIndex() ONLY when a sync
 *   landed new mail (result.processed > 0). On an already-archived mailbox
 *   every 10-min auto-sync tick returns processed = 0, so an index that was
 *   never built (or whose email-memory-state.json was lost) stayed empty
 *   FOREVER — every email_memory call answered "Email memory is empty".
 *   Verified on disk: archive 18,377 files, state file absent;
 *   buildIndex() itself worked fine (704 contacts / 1,894 threads in 1.3 s).
 *
 * The fix: build when mail landed OR when the index is still empty.
 * Best-effort, exactly as before — a memory failure never fails the sync.
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const fs = require2("fs");
const path = require2("path");
const { fileURLToPath } = require2("url");

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ipc/email-handlers-sync-oauth.js");
const source = fs.readFileSync(SRC, "utf8");

function makeZone(overrides = {}) {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
  };
  const ctx = {
    loadConfig: () => ({ emailMemory: { oauthRefreshToken: "rt", oauthEmail: "x@y.z" } }),
    saveConfig: () => {},
    DATA_DIR: "/tmp",
    getDATA_DIR: () => "/tmp",
    getPath: () => "/tmp",
    BrowserWindow: { getAllWindows: () => [] },
    path: require2("path"),
    fs: require2("fs"),
    fileAgent: null,
    gmailSync: {
      syncViaAPI: async () => ({ processed: 0 }),
      sync: async () => ({ processed: 0 }),
      configure: () => {},
      setAccessToken: () => {},
      cancel: () => {},
      getStatus: () => ({}),
    },
    gmailOAuth: { loadTokens: () => true, getValidToken: async () => ({ accessToken: "at" }) },
    detectProvider: () => null,
    listProviders: () => [],
    getProviderSettings: () => null,
    sessionTrustedTools: () => ({}),
    accountManager: {
      init: () => {},
      listAccounts: () => [],
      addAccount: () => ({ success: true, accountId: "a1" }),
      removeAccount: () => ({ success: true }),
      setEnabled: () => ({ success: true }),
    },
    emailIntelligence: {},
    draftEngine: {},
    approvalGateway: {},
    calendarIntelligence: {},
    ...overrides,
  };
  require2(SRC).applyEmailSyncOAuthZone(ipcMain, ctx);
  return handlers;
}

afterEach(() => {
  delete global.__emailMemory;
});

describe("email-memory index self-heal", () => {
  it("S1 empty index + processed=0 still builds (the whole bug)", async () => {
    let calls = 0;
    global.__emailMemory = {
      stats: () => ({ contacts: 0, threads: 0, processed: 0 }),
      buildIndex: async () => {
        calls++;
        return { scanned: 1, added: 1, saved: true };
      },
    };
    const handlers = makeZone();
    const res = await handlers["email-sync-start"](null, {});
    expect(res).toEqual({ processed: 0 });
    expect(calls).toBe(1);
  });

  it("S2 populated index + processed=0 does NOT rebuild (no needless work)", async () => {
    let calls = 0;
    global.__emailMemory = {
      stats: () => ({ contacts: 704, threads: 1894, processed: 3998 }),
      buildIndex: async () => {
        calls++;
        return { saved: true };
      },
    };
    const handlers = makeZone();
    await handlers["email-sync-start"](null, {});
    expect(calls).toBe(0);
  });

  it("S3 new mail (processed>0) still builds — original behaviour preserved", async () => {
    let calls = 0;
    global.__emailMemory = {
      stats: () => ({ contacts: 704, threads: 1894, processed: 3998 }),
      buildIndex: async () => {
        calls++;
        return { saved: true };
      },
    };
    const handlers = makeZone({
      gmailSync: {
        syncViaAPI: async () => ({ processed: 7 }),
        sync: async () => ({ processed: 7 }),
        configure: () => {},
        setAccessToken: () => {},
        cancel: () => {},
        getStatus: () => ({}),
      },
    });
    await handlers["email-sync-start"](null, {});
    expect(calls).toBe(1);
  });

  it("S4 a throwing stats() never blocks the build or fails the sync", async () => {
    let calls = 0;
    global.__emailMemory = {
      stats: () => {
        throw new Error("stats boom");
      },
      buildIndex: async () => {
        calls++;
        return { saved: true };
      },
    };
    const handlers = makeZone({
      gmailSync: {
        syncViaAPI: async () => ({ processed: 3 }),
        sync: async () => ({ processed: 3 }),
        configure: () => {},
        setAccessToken: () => {},
        cancel: () => {},
        getStatus: () => ({}),
      },
    });
    const res = await handlers["email-sync-start"](null, {});
    expect(res).toEqual({ processed: 3 });
    expect(calls).toBe(1);
  });

  it("S5 source pins: self-heal condition + stats probe present", () => {
    expect(source).toMatch(/indexEmpty/);
    expect(source).toMatch(/result\.processed > 0 \|\| indexEmpty/);
    expect(source).toMatch(/typeof mem\.stats === "function"/);
    // the old processed>0-only gate must be gone
    expect(source).not.toMatch(
      /if \(result\.processed > 0 && typeof global\.__emailMemory\?\.buildIndex === "function"\)/,
    );
  });
});
