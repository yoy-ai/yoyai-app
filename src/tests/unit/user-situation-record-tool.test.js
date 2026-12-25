"use strict";
/**
 * situation_record — the tool the prompt block tells the model to call.
 *
 * WHY [2026-12-22]: situation-actions.js (PR #5421) shipped the ledger and the
 * prompt block says "call situation_record", but the tool was never declared,
 * never dispatched, never enabled — a ghost instruction. The ledger stayed
 * empty forever. These tests pin the four links:
 *   1. declared in the model-facing catalog
 *   2. dispatched from tool-executor.js (dispatch-parity)
 *   3. present in the always-safe enabled set
 *   4. the handler actually records (and errors clearly without a summary)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const CATALOG = path.join(ROOT, "src/tool-handlers/tool-definitions/catalog-system-web.js");
const EXEC = path.join(ROOT, "src/tool-executor.js");
const SETFILE = path.join(ROOT, "src/tool-handlers/tool-enabled-set.js");
const FAMILY = path.join(ROOT, "src/tool-handlers/executor-situation-family.js");
const PATHS = require.resolve(path.join(ROOT, "src/runtime/paths.js"));

// MUST be awaited: the cache patch has to stay live for the whole async body,
// otherwise record() falls through to the REAL data dir and pollutes it.
async function withTempDataDir(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usr-record-tool-"));
  const real = require.cache[PATHS];
  const base = real ? real.exports : require(PATHS);
  require.cache[PATHS] = {
    id: PATHS,
    filename: PATHS,
    loaded: true,
    exports: Object.assign({}, base, { getDataDir: () => tmp }),
  };
  try {
    return await fn(tmp);
  } finally {
    if (real) require.cache[PATHS] = real;
    else delete require.cache[PATHS];
  }
}

describe("situation_record tool — the write-back link", () => {
  it("is declared in the model-facing catalog", () => {
    expect(fs.readFileSync(CATALOG, "utf8")).toMatch(/name:\s*"situation_record"/);
  });

  it("has a dispatch case in tool-executor.js (no ghost instruction)", () => {
    expect(fs.readFileSync(EXEC, "utf8")).toMatch(/case\s+"situation_record"\s*:/);
  });

  it("is in the always-safe enabled set", () => {
    const src = fs.readFileSync(SETFILE, "utf8");
    const core = src.slice(src.indexOf("_coreAlwaysSafeTools"), src.indexOf("_addToggledTools"));
    expect(core).toMatch(/"situation_record"/);
  });

  it("errors clearly when summary is missing (no silent no-op)", async () => {
    const { applySituationFamily } = require(FAMILY);
    function Fake() {}
    applySituationFamily(Fake);
    const te = new Fake();
    const r = await te._caseSituationFamily("situation_record", {});
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/summary/i);
  });

  it("records a real entry into the ledger and coalesces repeats", async () => {
    await withTempDataDir(async () => {
      const { applySituationFamily } = require(FAMILY);
      function Fake() {}
      applySituationFamily(Fake);
      const te = new Fake();
      const args = {
        site: "liteco.com.au",
        account: "user@example.com",
        summary: "configured SMTP app password",
        outcome: "ok",
      };
      const a = await te._caseSituationFamily("situation_record", args);
      expect(a.success).toBe(true);
      expect(a.recorded.site).toBe("liteco.com.au");
      const b = await te._caseSituationFamily("situation_record", args);
      expect(b.recorded.count).toBe(2);

      const actions = require(path.join(ROOT, "src/runtime/sdk/situation-actions.js"));
      const rows = actions.list();
      expect(rows.length).toBe(1);
      expect(rows[0].summary).toMatch(/SMTP app password/);
    });
  });
});
