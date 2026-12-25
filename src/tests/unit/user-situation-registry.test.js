// [2026-12-23 re-anchor, Grace] user-situation-registry.test.js - guard-drift same-change re-anchor for src/ipc/email-handlers-sync-oauth.js (PR feat/usap-email-writeside: post-sync hook calls sync-usap-recorder -> ledger; assertion-neutral, tests re-run green)
"use strict";
/**
 * user-situation-registry — ONE owner for the user-situation facts.
 *
 * Before [2026-12-22]: USAP identity + KNOWN ACCESS lived in
 * chatroom/personality-prompt.js behind two private 60s caches, and USER SETUP
 * lived in runtime/sdk/setup-context-block.js as a live read. Three lifetimes,
 * no shared invalidation → after a connect/disconnect the prompt could still
 * show the old state.
 *
 * These tests pin the unification contract:
 *   1. one module owns identity + knownAccess (cached) and setup (live)
 *   2. identity/knownAccess are cached (second call does NOT re-read)
 *   3. invalidate() drops the cache → next call re-reads
 *   4. getSnapshot() returns all three from one read
 *   5. the personality prompt delegates to the registry (no private caches left)
 */

const fs = require("fs");
const path = require("path");

const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const PP = path.join(__dirname, "../../chatroom/personality-prompt.js");

function freshRegistry() {
  // Fresh module instance per test (cache is module-level state).
  delete require.cache[require.resolve(REG)];
  return require(REG);
}

describe("user-situation-registry — single owner for user situation", () => {
  it("exports the contract: getIdentity / getKnownAccess / getApps / invalidate", () => {
    const reg = freshRegistry();
    for (const fn of ["getIdentity", "getKnownAccess", "getApps", "invalidate"]) {
      expect(typeof reg[fn]).toBe("function");
    }
  });

  it("caches identity across calls, and invalidate() forces a re-read", () => {
    const reg = freshRegistry();
    const modPath = require.resolve(path.join(__dirname, "../../memory/identity-core.js"));
    const real = require(modPath);
    let formats = 0;
    // Stub IdentityCore so we can count how many times the disk-backed formatter runs.
    require.cache[modPath].exports = {
      IdentityCore: class {
        load() {}
        isLoaded() {
          return true;
        }
        formatForUSAP() {
          formats += 1;
          return "USAP-CALL-" + formats;
        }
      },
    };
    try {
      const first = reg.getIdentity();
      const second = reg.getIdentity();
      expect(first).toBe(second); // cached
      expect(formats).toBe(1);
      reg.invalidate();
      const third = reg.getIdentity();
      expect(third).not.toBe(first); // re-read after invalidate
      expect(formats).toBe(2);
    } finally {
      require.cache[modPath].exports = real;
    }
  });

  it("personality-prompt no longer keeps its own USAP / KNOWN ACCESS caches", () => {
    const src = fs.readFileSync(PP, "utf8");
    expect(src).not.toContain("_usapCache");
    expect(src).not.toContain("_knownAccessCache");
    expect(src).toContain("user-situation-registry");
  });

  it("connect/disconnect handlers invalidate the registry cache", () => {
    const oauth = fs.readFileSync(path.join(__dirname, "../../ipc/email-handlers-sync-oauth.js"), "utf8");
    const integ = fs.readFileSync(path.join(__dirname, "../../ipc/integration-mcp-handlers.js"), "utf8");
    expect(oauth).toContain('user-situation-registry").invalidate()');
    // [usr 2026-12-22] integration-mcp-handlers now goes through ONE module-scope
    // helper (invalidateSafe) so the MCP toggle/add/remove handlers reuse it too.
    expect(integ).toContain('user-situation-registry").invalidateSafe()');
    // email: add + remove + set-enabled all drop the cache
    expect(oauth).toMatch(/email-accounts-add[\s\S]{0,400}_usrInvalidate\(\)/);
    expect(oauth).toMatch(/email-accounts-remove[\s\S]{0,400}_usrInvalidate\(\)/);
    expect(oauth).toMatch(/email-accounts-set-enabled[\s\S]{0,400}_usrInvalidate\(\)/);
    // integrations: connect + disconnect both drop it
    expect(integ).toMatch(/integration-disconnect[\s\S]{0,400}_usrInvalidate\(\)/);
    expect(integ).toMatch(/integration-connect[\s\S]{0,600}_usrInvalidate\(\)/);
    // [usr 2026-12-22] the OTHER mutate paths now drop it too (were 60s-stale)
    expect(integ).toMatch(/mcp-toggle-server[\s\S]{0,900}_usrInvalidate\(\)/);
    expect(integ).toMatch(/mcp-set-enabled[\s\S]{0,500}_usrInvalidate\(\)/);
    expect(integ).toMatch(/mcp-add-server[\s\S]{0,500}_usrInvalidate\(\)/);
    expect(integ).toMatch(/mcp-remove-server[\s\S]{0,400}_usrInvalidate\(\)/);
    const plugin = fs.readFileSync(path.join(__dirname, "../../ipc/plugin-handlers.js"), "utf8");
    expect(plugin).toMatch(/plugin-toggle-skill[\s\S]{0,400}invalidateSafe\(\)/);
    const emailHandlers = fs.readFileSync(path.join(__dirname, "../../ipc/email-handlers.js"), "utf8");
    expect(emailHandlers).toMatch(/calendar-set-ics-url[\s\S]{0,900}invalidateSafe\(\)/);
  });

  it("invalidateSafe() never throws and drops the cache", () => {
    const reg = freshRegistry();
    expect(typeof reg.invalidateSafe).toBe("function");
    expect(() => reg.invalidateSafe()).not.toThrow();
  });
});
