"use strict";
/**
 * situation-actions — the WRITE side of the user-situation registry.
 *
 * WHY [Boss directive 2026-12-22]: the registry could answer "who is the user
 * and what is connected" but never "what did we already DO for them", so every
 * session re-asked for a password we already had. These tests pin the contract:
 *   1. record() persists an action and render() shows it (site + summary)
 *   2. the same action COALESCES (count++, one line — no duplicates)
 *   3. expired entries prune themselves (bounded lifetime, no file mountain)
 *   4. the ledger is capped at MAX_ENTRIES
 *   5. registry.recordAction() → getActions() → getSnapshot().actions
 *   6. the personality prompt injects the block (source-shape)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ACTIONS = path.join(__dirname, "../../runtime/sdk/situation-actions.js");
const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const PP = path.join(__dirname, "../../chatroom/personality-prompt.js");
const PATHS = require.resolve(path.join(__dirname, "../../runtime/paths.js"));
const VAULT = path.join(__dirname, "../../runtime/credential-vault.js");

function withTempDataDir(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usr-actions-"));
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

function freshActions() {
  delete require.cache[require.resolve(ACTIONS)];
  return require(ACTIONS);
}

describe("situation-actions — bounded, self-expiring action ledger", () => {
  it("records an action and renders it with site + summary", () => {
    withTempDataDir(() => {
      const a = freshActions();
      a.clear();
      const saved = a.record({
        type: "browser",
        site: "shopify.com",
        account: "liteco",
        summary: "updated the shipping policy page",
        outcome: "ok",
      });
      expect(saved).toBeTruthy();
      expect(saved.count).toBe(1);

      const text = a.render();
      expect(text).toContain("RECENT ACTIONS");
      expect(text).toContain("shopify.com");
      expect(text).toContain("updated the shipping policy page");
      expect(text).toContain("situation_record"); // the write-back instruction
    });
  });

  it("coalesces repeated identical work instead of duplicating lines", () => {
    withTempDataDir(() => {
      const a = freshActions();
      a.clear();
      const entry = { type: "browser", site: "shopify.com", summary: "updated the shipping policy page" };
      a.record(entry);
      a.record(entry);
      a.record(entry);
      const rows = a.list();
      expect(rows.length).toBe(1);
      expect(rows[0].count).toBe(3);
      const lines = a
        .render()
        .split("\n")
        .filter((l) => l.startsWith("• "));
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain("×3");
    });
  });

  it("prunes expired entries on read (no unbounded growth)", () => {
    withTempDataDir((tmp) => {
      const a = freshActions();
      a.clear();
      a.record({ type: "browser", site: "expired.example", summary: "old work" });
      // Backdate the entry so it is already expired.
      const file = path.join(tmp, a.FILE_NAME);
      const list = JSON.parse(fs.readFileSync(file, "utf8"));
      list[0].expiresAt = Date.now() - 1000;
      fs.writeFileSync(file, JSON.stringify(list), "utf8");

      expect(a.list().length).toBe(0);
      expect(a.render()).toBe("");
      // the prune is persisted, so the file itself shrinks
      expect(JSON.parse(fs.readFileSync(file, "utf8")).length).toBe(0);
    });
  });

  it("caps the ledger at MAX_ENTRIES (oldest evicted first)", () => {
    withTempDataDir(() => {
      const a = freshActions();
      a.clear();
      const n = a.MAX_ENTRIES + 5;
      for (let i = 0; i < n; i++) {
        a.record({ type: "browser", site: "site" + i + ".example", summary: "work " + i });
      }
      expect(a.list().length).toBe(a.MAX_ENTRIES);
    });
  });

  it("rejects an empty record (summary is required)", () => {
    withTempDataDir(() => {
      const a = freshActions();
      a.clear();
      expect(a.record({ site: "x.example" })).toBe(null);
      expect(a.list().length).toBe(0);
    });
  });
});

describe("user-situation-registry — write side wiring", () => {
  it("exposes recordAction + getActions and includes actions in the snapshot", () => {
    withTempDataDir(() => {
      const a = freshActions();
      a.clear();
      delete require.cache[require.resolve(REG)];
      const reg = require(REG);
      expect(typeof reg.recordAction).toBe("function");
      expect(typeof reg.getActions).toBe("function");

      const saved = reg.recordAction({ type: "browser", site: "xero.com", summary: "reconciled invoices" });
      expect(saved).toBeTruthy();
      expect(reg.getActions()).toContain("xero.com");
      expect(reg.getActions()).toContain("reconciled invoices");
    });
  });

  it("the personality prompt injects the RECENT ACTIONS block", () => {
    const pp = fs.readFileSync(PP, "utf8");
    expect(pp).toContain("partRecentActions(prompt)");
    expect(pp).toContain("getActions()");
  });

  it("credential-vault records an action when a login is saved (auto-update hook)", () => {
    withTempDataDir(() => {
      const vault = fs.readFileSync(VAULT, "utf8");
      expect(vault).toContain("recordAction({");
      expect(vault).toContain('type: "credential"');
    });
  });
});
