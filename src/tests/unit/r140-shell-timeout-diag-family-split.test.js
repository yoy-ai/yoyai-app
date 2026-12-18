/**
 * R140 — shell-timeout-diag-family.js split lineage guard (AME Cycle 591, 2026-11-03)
 * 契約: tool-handlers/shell-run-command.js @ pinned 2258be8e5 lines 15-328 (314 行)
 *       _timedOutCommands Map + _normalizeTimedCmd / _noteShellTimeout /
 *       _buildShellTimeoutMessage / _spillDiag / _clampDiag / _cmdSignature /
 *       _cmdShape / _scanShellLine — byte-verbatim 搬去 tool-handlers/shell-timeout-diag-family.js。
 * 幾何: flat CJS band cut — closureDeps=0（C583-C590 pattern）；消費面 applyShellRunMixin
 *       經 host destructure require 回填（mixin body 裸識別字原樣），host 續 re-export 五鍵。
 * Fixture-free (56c7bf65 標準): 血統來源 git history pinned SHA 2258be8e5 (C590 head)。
 *
 * [beat 2026-11-17T23:12Z / row 8.1 class (ii)] G1 RE-PIN — evidence-based, NOT blind.
 * 208fd2240 "debt(2.5): src/tool-handlers 25 non-literal-fs sites -> boundary-fs single
 * owner" 在 split 之後落地，改寫了 band 內剛好 2 行（fs.mkdirSync/fs.writeFileSync ->
 * boundary.mkdirp/boundary.write）。因此 G1 用「列舉式 sanctioned map」轉換 pinned band
 * 後再做嚴格 314/314 比對：任何其他漂移照樣 fail；並額外斷言 family 內 fs.* 殘留 = 0，
 * 防止半轉換造成 latent ReferenceError。
 *
 * [debt beat 2026-11-19 / row 4.0 CC33] G1 RE-PIN #2 — 314-line band-compare ->
 * whole-file sha256（r204 pattern）。Sanctioned same-file split: timeout shape
 * classifier + 7-branch clause-(a) chain relocated VERBATIM from
 * _buildShellTimeoutMessage into single owners _classifyTimeoutShape /
 * _timeoutClauseA（debt row src::complexity::shell-timeout-diag-family.js::28,
 * CC33 -> 0）。Branch order、文案、require routing byte-identical；血統仍係
 * 2258be8e5。G1 結構錨 UNCONDITIONAL — re-pin 永遠買唔走佢哋。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const HOST = path.join(REPO, "tool-handlers/shell-run-command.js");
const FAM = path.join(REPO, "tool-handlers/shell-timeout-diag-family.js");
const PIN = "2258be8e5"; // C590 head — pre-split last-touch commit

const EXPORTED = [
  "_normalizeTimedCmd",
  "_noteShellTimeout",
  "_buildShellTimeoutMessage",
  "_clampDiag",
  "_cmdSignature",
];
const INTERNAL = ["_spillDiag", "_cmdShape", "_scanShellLine", "_timedOutCommands", "_HEREDOC_OPEN"];

// [re-pin #2 2026-11-19] whole-file sha256 AFTER the sanctioned CC33 split
// (_classifyTimeoutShape + _timeoutClauseA extracted verbatim from
// _buildShellTimeoutMessage; lineage still 2258be8e5). Structural anchors in
// G1 below are UNCONDITIONAL — re-pinning can never buy them out.
const FAM_SHA256 = "96dd7686dc75063548b583bf163fa757c1a9228544aa81ed348e342fa324aafb";

describe("r140: shell-run-command timeout/diag family split (C591)", () => {
  test("G1 lineage: family pinned by whole-file sha256 after sanctioned CC33 split", () => {
    const famRaw = fs.readFileSync(FAM, "utf8");
    // [re-pin #2 2026-11-19] was 314-line band-compare vs 2258be8e5; the sanctioned
    // CC33->0 split (row 4.0) moved the shape classifier + clause-(a) chain into
    // single owners _classifyTimeoutShape/_timeoutClauseA, so the band no longer
    // exists. Same protection class, stronger primitive (r204 pattern): sha256 of
    // the whole file. ANY drift — sanctioned or not — fails here until re-pinned
    // in the PR that carries it.
    const sha = crypto.createHash("sha256").update(famRaw, "utf8").digest("hex");
    expect(sha).toBe(FAM_SHA256);

    // conversion completeness: a half-converted family would throw ReferenceError at runtime
    expect(famRaw).not.toMatch(/\bfs\./);
  });

  test("G2 host zero-residue: band symbols left the main file", () => {
    const host = fs.readFileSync(HOST, "utf8");
    for (const sym of INTERNAL) {
      expect(host).not.toContain(sym);
    }
  });

  test("G3 host re-export parity: five public helpers still exported from host", () => {
    const host = require(HOST);
    for (const k of EXPORTED) {
      expect(typeof host[k]).toBe("function");
    }
    expect(typeof host.applyShellRunMixin).toBe("function");
  });

  test("G4 require-chain: family standalone + mixin wiring end-to-end", () => {
    const fam = require(FAM);
    expect(fam._normalizeTimedCmd("ls 2>&1")).toBe("ls 2>&1");
    expect(fam._clampDiag("x".repeat(6000)).length).toBeLessThan(700);
    expect(fam._noteShellTimeout("sleep 9")).toBe(1);
    const host = require(HOST);
    class Dummy {}
    host.applyShellRunMixin(Dummy);
    expect(typeof Dummy.prototype._runCommand).toBe("function");
  });

  test("G5 family header pins provenance and geometry", () => {
    const head = fs.readFileSync(FAM, "utf8").split("\n").slice(0, 10).join("\n");
    expect(head).toContain("AME C591");
    expect(head).toContain(PIN);
    expect(head).toContain("shell-run-command.js");
  });
});
