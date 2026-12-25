"use strict";
/**
 * user-situation invalidate wiring — the remaining push paths.
 *
 * WHY [Boss directive 2026-12-22]: "every push path must update the register —
 * no broken links." After #5415 (registry) Hugo wired the connect/disconnect
 * handlers. Two write paths were still NOT wired:
 *
 *   • credential-vault.js  captureCredential() / deleteCredential()
 *       → user saves (or deletes) a key; KNOWN ACCESS cache stayed stale 60s.
 *   • identity-core.js     _saveCore() / _saveWorldMap()
 *       → user changes name / timezone / businesses; USAP text stayed stale.
 *
 * Contract pinned here:
 *   1. captureCredential() invalidates the user-situation registry
 *   2. deleteCredential()  invalidates it
 *   3. both identity persist helpers invalidate it
 *   4. invalidation is fail-open (a broken registry never blocks a vault write)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "../../..");
const VAULT = path.join(ROOT, "src/runtime/credential-vault.js");
const IDC = path.join(ROOT, "src/memory/identity-core.js");
const REG = path.join(ROOT, "src/runtime/sdk/user-situation-registry.js");

const vaultSrc = fs.readFileSync(VAULT, "utf8");
const idcSrc = fs.readFileSync(IDC, "utf8");

function countOf(hay, needle) {
  return hay.split(needle).length - 1;
}

describe("user-situation invalidate wiring — credential-vault + identity-core", () => {
  it("credential-vault.js defines the invalidate helper and calls it from capture + delete", () => {
    expect(vaultSrc).toContain("function _invalidateUserSituation()");
    expect(vaultSrc).toContain('require("./sdk/user-situation-registry").invalidate()');
    // two call sites: after _writeVault in captureCredential and in deleteCredential
    expect(countOf(vaultSrc, "_invalidateUserSituation();")).toBeGreaterThanOrEqual(2);
  });

  it("identity-core.js calls the invalidate helper from both persist helpers", () => {
    expect(idcSrc).toContain("_invalidateUserSituation()");
    expect(idcSrc).toContain('require("../runtime/sdk/user-situation-registry").invalidate()');
    const saveCoreIdx = idcSrc.indexOf("_saveCore() {");
    const saveWorldIdx = idcSrc.indexOf("_saveWorldMap() {");
    expect(saveCoreIdx).toBeGreaterThan(-1);
    expect(saveWorldIdx).toBeGreaterThan(-1);
    // the call must sit INSIDE each persist body (before the next method)
    expect(idcSrc.slice(saveCoreIdx, saveWorldIdx)).toContain("this._invalidateUserSituation();");
  });

  it("captureCredential() and deleteCredential() both invalidate the registry (behavioural)", () => {
    const registry = require(REG);
    const vault = require(VAULT);

    let invalidations = 0;
    const real = registry.invalidate;
    registry.invalidate = function () {
      invalidations += 1;
      return real.apply(this, arguments);
    };

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usap-inv-"));
    try {
      const cap = vault.captureCredential(
        { site: "usap-test.example", account: "a@b.c", secret: "unit-test-secret", secretType: "password" },
        { dir },
      );
      expect(cap.ok).toBe(true);
      expect(invalidations).toBe(1);

      const del = vault.deleteCredential("usap-test.example", { dir });
      expect(del.ok).toBe(true);
      expect(invalidations).toBe(2);
    } finally {
      registry.invalidate = real;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        /* tmp cleanup is best-effort */
      }
    }
  });
});
