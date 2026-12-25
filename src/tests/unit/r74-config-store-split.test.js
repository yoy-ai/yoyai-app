// [re-anchor 2026-12-21 — Charles, Rosetta guard] src/main/whenready-orchestrator.js touched (one delayed require('./rosetta-guard') call after createWindow); no assertion moved — suite re-run green.
// [2026-12-19 re-anchor, Brian] r74-config-store-split.test.js - guard-drift same-change re-anchor for src/main/ai-chat-helpers.js
// Source touched in this change: require to a stripped Pro module (ame/nightshift) removed.
// All assertions against the above re-run green in the same change - no assertion flips.
const describe0 = global.describe,
  it0 = global.it,
  expect0 = global.expect;
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const MAIN = path.join(ROOT, "src/main.js");
const PART = path.join(ROOT, "src/config-store.js");
// C72 surgery artifact — exists only on the machine that ran the refactor.
const BAK = path.resolve(__dirname, "../../../backups/main.js.pre-c72-config-family-20261019.bak");
const execFileSync = require("child_process").execFileSync;
import { countMatches } from "../helpers/source-pin.js";

describe("C72 config-store split", () => {
  it.skipIf(!fs.existsSync(BAK))("G1: lineage — zone re-insert round-trip byte-equal vs backup", () => {
    const bak = fs.readFileSync(BAK, "utf8");
    const main = fs.readFileSync(MAIN, "utf8");
    // zone in part (between header end and module.exports rider)
    const part = fs.readFileSync(PART, "utf8");
    const zoneStart = part.indexOf("function _decryptKeys");
    const zoneEnd = part.lastIndexOf("module.exports");
    const partZone = part
      .slice(
        part.indexOf("\n", zoneStart - 1) === -1
          ? 0
          : part.lastIndexOf("\n", part.indexOf("// ctx contract") + 5) === -1
            ? zoneStart
            : part.indexOf(
                "\n",
                part.indexOf("// (main.js: configCtx at module level; setupPaths() syncs real values in)") + 1,
              ) + 1,
        zoneEnd,
      )
      .replace(/\n$/, "");
    // simpler: extract transformed zone = from first "function _decryptKeys" to just before "\nmodule.exports"
    const z0 = part.indexOf("function _decryptKeys");
    const z1 = part.indexOf("\nmodule.exports");
    const transformed = part.slice(z0, z1).replace(/\n$/, ""); // strip part-file trailing newline
    const inverse = transformed.replace(/ctx\./g, "");
    const b0 = bak.indexOf("function _decryptKeys");
    const migIdx = bak.indexOf("// ── Config migration: ensure clipboardAccess");
    const bEnd = bak.lastIndexOf("}", migIdx) + 1;
    const origZone = bak.slice(b0, bEnd);
    expect(inverse).toBe(origZone);
  });
  it("G2: wiring — main.js requires ./config-store with configCtx factory", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(main).toContain('require("./config-store")(configCtx)');
    expect(main).toContain("const configCtx = { DATA_DIR: null, CONFIG_FILE: null, fs, fileKeyring, safeStorage };");
  });
  it("G3: setupPaths ctx-sync — late binding assignments present (C75 amendment: moved to part)", () => {
    // C75 (2026-10-20): setupPaths zone moved to src/setup-paths.js; the sync lines
    // `configCtx.DATA_DIR = DATA_DIR;` / `configCtx.CONFIG_FILE = CONFIG_FILE;` moved
    // WITH it (now `ctx.configCtx.DATA_DIR = ctx.DATA_DIR;` etc. in the part).
    // Pinned in part file; wiring-side proof: r77 G6 asserts main.js setupCtx
    // exposes configCtx getter to the part. Same amendment pattern as r23 C74.
    const main = fs.readFileSync(MAIN, "utf8");
    const part75 = fs.readFileSync(path.join(ROOT, "src/setup-paths.js"), "utf8");
    expect(part75).toMatch(/ctx\.configCtx\.DATA_DIR = ctx\.DATA_DIR;/);
    expect(part75).toMatch(/ctx\.configCtx\.CONFIG_FILE = ctx\.CONFIG_FILE;/);
    expect(main).toMatch(/get\s+configCtx\(\)\s*\{\s*return\s+configCtx;\s*\}/); // [2026-11-07] ws-tolerant
  });
  it("G4: zone gone — zero _decryptKeys/loadConfig/saveConfig fn decls in main", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    expect(/^function _decryptKeys\(/m.test(main)).toBe(false);
    expect(/^function loadConfig\(/m.test(main)).toBe(false);
    expect(/^function saveConfig\(/m.test(main)).toBe(false);
  });
  it("G5: part purity — 0 raw module-scope refs in CODE (strings/comments exempt)", () => {
    const part = fs.readFileSync(PART, "utf8");
    let body = part.slice(part.indexOf("function _decryptKeys"));
    // strip line comments + string literals (log prose legitimately names safeStorage)
    body = body
      .replace(/\/\/[^\n]*/g, "")
      .replace(/"(?:[^"\\]|\\.)*"/g, '""')
      .replace(/'(?:[^'\\]|\\.)*'/g, "''")
      .replace(/`(?:[^`\\]|\\.)*`/g, "``");
    for (const name of ["DATA_DIR", "CONFIG_FILE", "fileKeyring", "safeStorage"]) {
      const re = new RegExp("(?<![\\w.$])" + name + "(?![\\w$])", "g");
      const hits = countMatches(body, re);
      expect(hits).toBe(0);
    }
  });
  it("G6: geometry — main.js under 175KB", () => {
    const st = fs.statSync(MAIN);
    expect(st.size).toBeLessThan(175000);
  });
  it("G7: node --check both files parse", () => {
    expect(() => execFileSync("node", ["--check", MAIN], { timeout: 120000, stdio: "pipe" })).not.toThrow();
    expect(() => execFileSync("node", ["--check", PART], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });
  it("G8: call sites intact — loadConfig/saveConfig still called in main", () => {
    const main = fs.readFileSync(MAIN, "utf8");
    // C187 re-pin: whenready-lifecycle extraction moved 2 loadConfig( call sites into
    // src/main/whenready-lifecycle.js — count BOTH files (combined 12 observed);
    // C190 re-pin: whenready-gmail-oauth extraction moved 1 loadConfig( call site into
    // src/main/whenready-gmail-oauth.js — count THREE files (combined 12 observed: main 9 + lifecycle 2 + gmail-oauth 1);
    const lcMod = fs.readFileSync(path.join(ROOT, "src/main/whenready-lifecycle.js"), "utf8");
    // 2026-12-09 re-anchor (email OAuth bridge): whenready-gmail-oauth.js now reads
    // oauthClientId/oauthClientSecret first and hands saved tokens to loadTokens —
    // its loadConfig( call-site count is unchanged (still 1).
    const goMod = fs.readFileSync(path.join(ROOT, "src/main/whenready-gmail-oauth.js"), "utf8");
    // C195 re-pin: whenready-boot-config extraction moved 1 loadConfig( call site into
    // src/main/whenready-boot-config.js — count FOUR files (combined 12 observed: main 8 + lifecycle 2 + gmail-oauth 1 + boot-config 1);
    const bcMod = fs.readFileSync(path.join(ROOT, "src/main/whenready-boot-config.js"), "utf8");
    // C207 re-pin: QA/Nerve zone extraction moved 1 loadConfig( call site (send-message fallback
    // direct-AI path) into src/ipc/qa-nerve-zone-registration.js — count FIVE files (combined 12
    // observed: main 7 + lifecycle 2 + gmail-oauth 1 + boot-config 1 + qa-nerve-zone 1);
    const qnMod = fs.readFileSync(path.join(ROOT, "src/ipc/qa-nerve-zone-registration.js"), "utf8");
    // C226 re-pin: chatWithAI+memory extraction moved 1 loadConfig( call site (chatWithAI tool-gate)
    // into src/main/ai-chat-helpers.js — count SIX files (combined 12: main 6 + lifecycle 2 + gmail-oauth 1 + boot-config 1 + qa-nerve-zone 1 + ai-chat-helpers 1);
    const achMod = fs.readFileSync(path.join(ROOT, "src/main/ai-chat-helpers.js"), "utf8");
    // C231 re-pin: checkSecurity extraction moved 1 loadConfig( call site into
    // src/main/security-gate.js — count SEVEN files (combined 12: main 5 + lifecycle 2 + gmail-oauth 1 + boot-config 1 + qa-nerve-zone 1 + ai-chat-helpers 1 + security-gate 1);
    const sgMod = fs.readFileSync(path.join(ROOT, "src/main/security-gate.js"), "utf8");
    // C440 re-pin: AI kill-switch extraction moved 1 loadConfig( call site (loadKillSwitch body)
    // into src/main/ai-kill-switch.js — count EIGHT files (combined 12: main 4 + lifecycle 2 + gmail-oauth 1 + boot-config 1 + qa-nerve-zone 1 + ai-chat-helpers 1 + security-gate 1 + ai-kill-switch 1);
    const ksMod = fs.readFileSync(path.join(ROOT, "src/main/ai-kill-switch.js"), "utf8");
    // C442 re-pin: boot config migrations extraction moved 3 loadConfig( + 2 saveConfig( call sites
    // into src/main/boot-migrations.js — count NINE files (combined 12: main 1 + lifecycle 2 + gmail-oauth 1 + boot-config 1 + qa-nerve-zone 1 + ai-chat-helpers 1 + security-gate 1 + ai-kill-switch 1 + boot-migrations 3);
    const bmMod = fs.readFileSync(path.join(ROOT, "src/main/boot-migrations.js"), "utf8");
    // AME C481 2026-10-31: whenReady body → src/main/whenready-orchestrator.js — its
    // whenready-comm ctx passes `loadConfig` as a LIVE GETTER (get loadConfig() { return loadConfig; }),
    // which this census counts as 1 call site. Floor unchanged (≥12), census now spans main+ten modules.
    const woc = fs.readFileSync(path.join(ROOT, "src/main/whenready-orchestrator.js"), "utf8");
    const lc =
      (main.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (lcMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (goMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (bcMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (qnMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (achMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (sgMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (ksMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (bmMod.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length +
      (woc.match(/[^_a-zA-Z.]loadConfig\s*\(/g) || []).length;
    const sc =
      (main.match(/[^_a-zA-Z.]saveConfig\s*\(/g) || []).length +
      (bmMod.match(/[^_a-zA-Z.]saveConfig\s*\(/g) || []).length;
    expect(lc).toBeGreaterThanOrEqual(12); // C179 re-pin: whenready-comm extraction moved 2 loadConfig( call sites into src/main/whenready-comm.js — 12 observed; C160 re-pin: initAccountSystem moved its loadConfig( sites into src/ipc/account-system.js; C153: 16 pre-C160; C442 re-pin: boot-migrations moved 3 — combined 12 across nine files; C481 re-pin: orchestrator whenready-comm live-getter adds 1, main boot call moved out — 11+1=12, floor unchanged
    expect(sc).toBeGreaterThanOrEqual(2); // C442 re-pin: boot-migrations moved BOTH saveConfig( sites out of main (main 0 + boot-migrations 2 = combined 2); C73: 4-1=3 pre-C442 main-only
  });
});
