/**
 * AME Cycle 531 (2026-11-02): main.js integration + account init family extraction contract.
 *
 * initIntegrations (L159-173, zone sha af371b91eb3cd869) + the account impl require
 * (L179, sha 19ec52f85211afde) + the async initAccountSystem wrapper (L184-197, zone sha
 * 3018487cf7862409 @ pre-cut a3cd55efa, main.js 35,523B) were carved out of src/main.js
 * into src/main/integration-account-init-family.js (factory DI, C224/C424/C426 idiom).
 * Post-cut main.js 35,422B / band 3,334B.
 *
 * FIVE documented rewrites (C528 idiom — live lets STAY in main.js as single source
 * of truth; crash-zone readers L334/L358 keep reading local feedbackRouter):
 *   1. integrationManager assignment -> const + setIntegrationManager() writeback
 *   2. dataDir: DATA_DIR -> dataDir: getDATA_DIR()   (TDZ: DATA_DIR let L236, set at runtime)
 *   3. host DATA_DIR, -> DATA_DIR: getDATA_DIR(),
 *   4. betaFeedback = accountSystemState.betaFeedback -> setBetaFeedback(...)
 *   5. feedbackRouter = accountSystemState.feedbackRouter -> setFeedbackRouter(...)
 * Everything else verbatim. Wiring sits AFTER boot-migrations (loadConfig is const L369,
 * declared after the old L159 zone — C227/C231 TDZ idiom).
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — family shape: single factory export; the ONLY top-level require is the inert
 *       ../ipc/account-system impl (ipc registration happens at call time, not load).
 *  G2 — pre-cut provenance: blob a3cd55efa zones pinned by sha; verbatim needles of
 *       both arms survive inside the band.
 *  G3 — needles clean: definitions/impl-require/accountSystemState left main.js.
 *  G4 — wiring: family delegator exactly once, before the whenReady shorthand usage
 *       (initMemorySystem, initToolExecutor, initIntegrations, initAccountSystem, ...);
 *       boot-migrations run AFTER setupPaths() (2026-11-24 re-pin, #4622).
 *  G5 — rewrite census (body-only, C527 lesson): the 5 documented rewrites each
 *       exactly once; original getter pass-throughs untouched.
 *  G6 — node --check both files.
 *  G7 — geometry ratchet: main.js <= 35,425B (also < r129 ceiling 35,530 so the
 *       inherited battery needs no re-pin; NOTE #1026-#1029 unmerged — re-base post-merge).
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MAIN_P = path.join(ROOT, "src/main.js");
const BAND_P = path.join(ROOT, "src/main/integration-account-init-family.js");
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

describe("r130 integration + account init family split (AME C531)", () => {
  const mainSrc = fs.readFileSync(MAIN_P, "utf8");
  const bandSrc = fs.readFileSync(BAND_P, "utf8");
  const bandBody = bandSrc.slice(bandSrc.indexOf("} = ctx;")); // body-only (C527 lesson)

  it("G1: factory export shape, single inert top-level require, no side effects", () => {
    expect(bandSrc).toContain("module.exports = { createIntegrationAccountInitFamily };");
    const reqs =
      bandSrc.slice(0, bandSrc.indexOf("function createIntegrationAccountInitFamily")).match(/require\(/g) || [];
    expect(reqs.length).toBe(1); // only the impl require above the factory
    expect(bandSrc).toContain('require("../ipc/account-system")');
    expect(bandSrc).toContain("function createIntegrationAccountInitFamily(ctx)");
  });

  it("G2: pre-cut provenance — blob a3cd55efa zones pinned by sha + verbatim arm needles", () => {
    let pre;
    try {
      pre = execSync(`git -C "${ROOT}" show a3cd55efa:src/main.js`, { encoding: "utf8", maxBuffer: 1 << 24 });
    } catch {
      pre = fs.readFileSync(path.join(ROOT, "backups/c531-main-pre.js"), "utf8");
    }
    const L = pre.split("\n");
    expect(sha(L.slice(158, 173).join("\n"))).toBe("af371b91eb3cd869"); // L159-173 initIntegrations
    expect(sha(L.slice(178, 179).join("\n"))).toBe("19ec52f85211afde"); // L179 impl require
    expect(sha(L.slice(183, 197).join("\n"))).toBe("3018487cf7862409"); // L184-197 wrapper
    // verbatim needles (require-specs rebased ./ -> ../, C160 idiom, documented)
    expect(bandBody).toContain('const IntegrationManager = require("../integrations/manager");');
    expect(bandBody).toContain("integrationManager.loadConfigured();");
    expect(bandBody).toContain("global.integrationManager = integrationManager;");
    expect(bandBody).toContain('console.error("[MAIN] Integration manager init error:", e.message);');
    expect(bandBody).toContain("const session = await _initAccountSystemImpl({");
    expect(bandBody).toContain("getToolExecutor,");
    expect(bandBody).toContain("getMainWindow,");
    expect(bandBody).toContain("return session;");
  });

  it("G3: needles clean — family definitions left main.js exactly once into the band", () => {
    expect(mainSrc.includes("function initIntegrations")).toBe(false);
    expect(mainSrc.includes("async function initAccountSystem")).toBe(false);
    expect(mainSrc.includes("_initAccountSystemImpl")).toBe(false);
    expect(mainSrc.includes("accountSystemState")).toBe(false);
    expect(mainSrc.includes('require("./ipc/account-system")')).toBe(false);
    expect(bandBody.split("function initIntegrations").length).toBe(2);
    expect(bandBody.split("async function initAccountSystem").length).toBe(2);
    // live lets stay in main.js (crash-zone single source of truth)
    expect(mainSrc).toContain("let integrationManager = null;");
    expect(mainSrc).toContain("let betaFeedback = null;");
    expect(mainSrc).toContain("let feedbackRouter = null;");
    expect(mainSrc).toContain(
      'if (feedbackRouter) feedbackRouter.reportPotentialIssue(`uncaughtException: ${error.message}`, { module: "main" });',
    );
    expect(mainSrc).toContain(
      'if (feedbackRouter) feedbackRouter.reportPotentialIssue(`unhandledRejection: ${reason}`, { module: "main" });',
    );
  });

  it("G4: delegator wiring before whenReady shorthand usage; boot-migrations after setupPaths", () => {
    const wf = 'require("./main/integration-account-init-family").createIntegrationAccountInitFamily';
    expect(mainSrc.split(wf).length).toBe(2); // exactly once
    // [W329-era re-base 2026-11-07] whenReady shorthand list is now a multi-line
    // orchestrator object literal (whenready-orchestrator) — anchor on the first
    // shorthand property instead of the one-line list.
    const use = mainSrc.indexOf("  initMemorySystem,");
    const decl = mainSrc.indexOf(wf);
    expect(decl).toBeGreaterThan(-1);
    expect(use).toBeGreaterThan(decl); // whenReady consumers see the const bindings

    // [2026-11-24 re-pin, #4622] boot-migrations moved OUT of main.js module
    // scope: run there they preceded setupPaths(), so loadConfig() read an
    // undefined CONFIG_FILE and every migration silently no-opped. They now run
    // inside whenReady, immediately after setupPaths(), via
    // whenready-boot-config.js. The old "boot require before decl" ordering is
    // no longer assertable on main.js — assert the invariant where it lives now.
    expect(mainSrc.includes('require("./main/boot-migrations").runBootConfigMigrations')).toBe(false);
    const bootCfg = fs.readFileSync(path.join(ROOT, "src/main/whenready-boot-config.js"), "utf8");
    const setupIdx = bootCfg.indexOf("setupPaths();");
    const migIdx = bootCfg.indexOf("runBootConfigMigrations");
    expect(setupIdx).toBeGreaterThan(-1); // setupPaths still invoked by the boot chain
    expect(migIdx).toBeGreaterThan(setupIdx); // migrations see live paths/config
    // the whenReady chain that runs them is still required after the family decl
    const orch = mainSrc.indexOf('require("./main/whenready-orchestrator")');
    expect(orch).toBeGreaterThan(decl);
  });

  it("G5: documented-rewrite census (body-only) — 5 rewrites exactly once, zero others", () => {
    expect(bandBody.split("setIntegrationManager(integrationManager);").length).toBe(2);
    expect(bandBody.split("setBetaFeedback(accountSystemState.betaFeedback);").length).toBe(2);
    expect(bandBody.split("setFeedbackRouter(accountSystemState.feedbackRouter);").length).toBe(2);
    expect(bandBody.split("getDATA_DIR()").length).toBe(3); // call + 2 mentions? no: exactly 2 calls
    expect(bandBody.split("dataDir: getDATA_DIR(),").length).toBe(2);
    expect(bandBody.split("DATA_DIR: getDATA_DIR(),").length).toBe(2);
    expect(bandBody.split("const integrationManager = new IntegrationManager({").length).toBe(2);
    // original pass-throughs stay verbatim (no rewrite creep)
    expect(bandBody).toContain("loadConfig,");
    expect(bandBody).toContain("app,");
    expect(bandBody).toContain("ipcMain,");
  });

  it("G6: node --check both files", () => {
    execSync(`node --check "${MAIN_P}"`);
    execSync(`node --check "${BAND_P}"`);
  });

  it("G7: geometry ratchet — main.js <= 35,425B (< r129 ceiling 35,530)", () => {
    expect(Buffer.byteLength(mainSrc, "utf8")).toBeLessThanOrEqual(35425);
    expect(Buffer.byteLength(mainSrc, "utf8")).toBeLessThanOrEqual(35530); // inherited r129 stays green
    expect(Buffer.byteLength(bandSrc, "utf8")).toBeGreaterThanOrEqual(3000);
  });
});
