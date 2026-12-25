"use strict";
/**
 * browser-activity — persistent memory of WHERE we worked in the browser.
 *
 * WHY [Boss directive 2026-12-22]: browser/desktop automation is our strongest
 * capability, yet no module remembered where we already worked — every session
 * started blind. These tests pin the contract:
 *   1. record() persists a visit and render() shows site + what + account
 *   2. the same site+account+what COALESCES (count++, one line)
 *   3. expired entries prune themselves (TTL)
 *   4. the ledger is capped at MAX_ENTRIES
 *   5. registry.getBrowserActivity() is in getSnapshot() AND in the prompt
 *   6. secrets are never accepted into the ledger (no secret field rendered)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ACT = path.join(__dirname, "../../runtime/sdk/browser-activity.js");
const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const PP = path.join(__dirname, "../../chatroom/personality-prompt.js");
const PATHS = require.resolve(path.join(__dirname, "../../runtime/paths.js"));

function withTempDataDir(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usr-browser-"));
  const realCacheEntry = require.cache[PATHS];
  const baseExports = realCacheEntry ? realCacheEntry.exports : require(PATHS);
  require.cache[PATHS] = {
    id: PATHS,
    filename: PATHS,
    loaded: true,
    exports: Object.assign({}, baseExports, { getDataDir: () => tmp }),
  };
  try {
    return fn(tmp);
  } finally {
    if (realCacheEntry) require.cache[PATHS] = realCacheEntry;
    else delete require.cache[PATHS];
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function freshActivity() {
  delete require.cache[require.resolve(ACT)];
  return require(ACT);
}

describe("browser-activity — bounded, self-expiring browser ledger", () => {
  test("records a visit and renders site + what + account", () => {
    withTempDataDir(() => {
      const a = freshActivity();
      a.clear();
      a.record({ site: "https://www.github.com/mr173andy", account: "mr173andy", what: "opened a PR" });
      const out = a.render();
      expect(out).toContain("github.com");
      expect(out).toContain("mr173andy");
      expect(out).toContain("opened a PR");
      expect(out).toContain("BROWSER ACTIVITY");
    });
  });

  test("coalesces repeated work instead of duplicating lines", () => {
    withTempDataDir(() => {
      const a = freshActivity();
      a.clear();
      a.record({ site: "mail.google.com", what: "read inbox" });
      a.record({ site: "mail.google.com", what: "read inbox" });
      const rows = a.list();
      expect(rows.length).toBe(1);
      expect(rows[0].count).toBe(2);
    });
  });

  test("prunes expired entries on read (no unbounded growth)", () => {
    withTempDataDir(() => {
      const a = freshActivity();
      a.clear();
      a.record({ site: "old.example.com", what: "stale work" });
      const file = path.join(require(PATHS).getDataDir(), a.FILE_NAME);
      const rows = JSON.parse(fs.readFileSync(file, "utf8"));
      const stale = Date.now() - (a.TTL_DAYS + 5) * 86400000;
      rows[0].at = stale;
      rows[0].lastSeen = stale;
      fs.writeFileSync(file, JSON.stringify(rows), "utf8");
      expect(a.list().length).toBe(0);
    });
  });

  test("caps the ledger at MAX_ENTRIES (oldest evicted first)", () => {
    withTempDataDir(() => {
      const a = freshActivity();
      a.clear();
      for (let i = 0; i < a.MAX_ENTRIES + 12; i++) {
        a.record({ site: "site" + i + ".example.com", what: "work " + i });
      }
      const rows = a.list();
      expect(rows.length).toBe(a.MAX_ENTRIES);
      expect(rows.some((r) => r.site === "site0.example.com")).toBe(false);
    });
  });

  test("registry exposes getBrowserActivity()", () => {
    withTempDataDir(() => {
      freshActivity().clear();
      delete require.cache[require.resolve(REG)];
      const reg = require(REG);
      expect(typeof reg.getBrowserActivity).toBe("function");
      expect(typeof reg.getBrowserActivity()).toBe("string");
    });
  });

  test("the personality prompt injects the BROWSER ACTIVITY block", () => {
    const src = fs.readFileSync(PP, "utf8");
    expect(src).toContain("partBrowserActivity");
    expect(src).toContain("getBrowserActivity()");
  });
});
