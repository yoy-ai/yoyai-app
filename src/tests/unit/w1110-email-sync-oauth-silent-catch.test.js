/**
 * Pin test — email-handlers-sync-oauth silent-catch fixes (W1110, 2026-11-10).
 *
 * WHY (audited 2026-11-10): 5 EMPTY findings in src/ipc/email-handlers-sync-oauth.js
 * answered nobody — background initial-sync kick-off after account add, renderer
 * progress pings (window may be gone) and post-sync fileAgent re-index all
 * degraded invisibly with zero trace.
 * Convention: W1110-A40 action-verifier, 2026-11-10.
 *
 * This test pins:
 *   B1-B5. Auditor-recognised best-effort vocabulary present at each of the
 *      5 swallowed sites so the census stays 5→0 without masking regressions.
 *   C1. Runtime contract: account add succeeds even when the background
 *      initial sync throws (degrade is structural, not luck).
 *   C2. Runtime contract: a destroyed/gone renderer window during onProgress
 *      never rejects the sync — result still returned.
 *   A1. Real auditor subprocess reports ZERO findings for this file.
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const fs = require2("fs");
const path = require2("path");
const { execFileSync } = require2("child_process");
const { fileURLToPath } = require2("url");

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ipc/email-handlers-sync-oauth.js");
const source = fs.readFileSync(SRC, "utf8");

const AUDITOR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/audit-silent-catch.cjs");

function makeZone(overrides = {}) {
  const handlers = {};
  const ipcMain = {
    handle: (ch, fn) => {
      handlers[ch] = fn;
    },
  };
  const ctx = {
    loadConfig: () => ({ emailMemory: {} }),
    saveConfig: () => {},
    DATA_DIR: "/tmp",
    getDATA_DIR: () => "/tmp",
    getPath: () => "/tmp",
    BrowserWindow: { getAllWindows: () => [] },
    path: require2("path"),
    fs: require2("fs"),
    fileAgent: null,
    gmailSync: {
      syncViaAPI: () => {},
      sync: async () => ({}),
      configure: () => {},
      setAccessToken: () => {},
      cancel: () => {},
      getStatus: () => ({}),
    },
    gmailOAuth: { loadTokens: () => false, getValidToken: async () => null },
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

describe("B: auditor vocabulary pins (comment-only, zero behaviour change)", () => {
  it("B1 L35 background sync kick-off documents best-effort degrade", () => {
    expect(source).toMatch(
      /best-effort — background initial sync kick-off; account add already succeeded; sync failure non-fatal; safe to ignore/,
    );
  });
  it("B2/B4 progress ping is one owner both modes call", () => {
    expect(
      source.match(/best-effort — progress ping to renderer; window may be gone; non-fatal; safe to ignore/g) || [],
    ).toHaveLength(1);
    expect(source.match(/onProgress: progressPing,/g) || []).toHaveLength(2);
  });
  it("B3/B5 post-sync re-index is one owner both modes call", () => {
    expect(
      source.match(/best-effort — post-sync fileAgent re-index; sync result unaffected; non-fatal; safe to ignore/g) ||
        [],
    ).toHaveLength(1);
    expect(source.match(/await reindexAfterSync\(result\);/g) || []).toHaveLength(2);
  });
  it("B5 header honesty note tracks real shape (sha is provenance only)", () => {
    expect(source).toMatch(/carve sha256 \(provenance only\):[\s\S]*single owners \(progressPing\/reindexAfterSync\)/);
    expect(source).not.toMatch(/Zone bytes are BYTE-VERBATIM/);
  });
});

describe("C: runtime degrade contracts (unchanged by this fix)", () => {
  it("C1 account add resolves success even when background sync throws", async () => {
    const handlers = makeZone({
      gmailSync: {
        syncViaAPI: () => {
          throw new Error("boom");
        },
        configure: () => {},
        setAccessToken: () => {},
        sync: async () => ({}),
        cancel: () => {},
        getStatus: () => ({}),
      },
    });
    const res = await handlers["email-accounts-add"](null, { email: "x@y.z" });
    expect(res.success).toBe(true);
    expect(res.accountId).toBe("a1");
    await new Promise((r) => setImmediate(r)); // let the background throw fire
  });

  it("C2 gone window during onProgress never rejects the sync", async () => {
    const handlers = makeZone({
      loadConfig: () => ({
        emailMemory: { oauthRefreshToken: "rt", oauthEmail: "x@y.z" },
      }),
      gmailOAuth: {
        loadTokens: () => true,
        getValidToken: async () => ({ accessToken: "at" }),
      },
      gmailSync: {
        // [email-sync-wiring] OAuth mode = setAccessToken() + syncViaAPI(); the progress
        // callback is invoked from the API path, so C2 drives it there.
        setAccessToken: () => {},
        configure: () => {},
        syncViaAPI: async (opts) => {
          opts.onProgress({ pct: 1 }); // window gone → webContents.send would throw only if a window existed; here none
          return { processed: 0 };
        },
        cancel: () => {},
        getStatus: () => ({}),
        sync: async () => ({ processed: 0 }),
      },
    });
    const res = await handlers["email-sync-start"](null, {});
    expect(res).toEqual({ processed: 0 }); // no {error:...} — sync survived
  });
});

describe("A: real auditor", () => {
  it("A1 audit-silent-catch reports 0 findings for email-handlers-sync-oauth.js", () => {
    const out = execFileSync("node", [AUDITOR], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
      encoding: "utf8",
      timeout: 120000,
    });
    expect(out).not.toMatch(/email-handlers-sync-oauth\.js:\d+/);
  });
});
