/**
 * AME Cycle 525 (2026-11-02): main.js APP STARTUP IPC band extraction contract.
 *
 * The six-register startup band (ai-kill-switch loader + ai-engine + autoloop-abort +
 * cliany-ollama + integration-oauth + mlx handler registrations, L566-627 = 62 lines /
 * zone sha ba14213486ff31e3 @ pre-cut 701186a8b, main.js 36,063B) was carved out of
 * src/main.js VERBATIM into src/main/startup-ipc-band.js (factory DI, C426 ipc-wiring
 * idiom). Post-cut main.js 34,443B / band 4,186B / 90 lines.
 *
 * Documented deltas (3 rewrites, semantics-preserving):
 *   getDATA_DIR: () => DATA_DIR  ->  getDATA_DIR: () => ctx.DATA_DIR   (×2)
 * DATA_DIR is a boot-time `let` assigned by setupPaths() long after module load —
 * destructuring it would freeze undefined; the ctx getter keeps the closure live
 * (C426 contract). All other deps are stable-by-wiring-time and destructured.
 *   } catch (_) {}  ->  catch (err) + one bounded console.error   [debt 2026-11-13:
 * get-ai-status re-register swallow -> bounded log (house rule; PR #2185)]
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — band module shape: factory export, ZERO top-level requires (requires live
 *       inside the factory body only) — requiring the module has no side effects.
 *  G2 — byte round-trip vs pinned pre-cut (git 701186a8b blob): zone sha
 *       ba14213486ff31e3; extracted body === zone modulo 6 require rebases +
 *       the 3 documented rewrites (2 DATA_DIR getters + 1 bounded-log catch).
 *  G3 — needles gone from main.js (createAiKillSwitch call, registerMlxHandlers,
 *       registerIntegrationOauthHandlers, ai-engine-handlers require); exactly ONE
 *       createStartupIpcBand delegator call.
 *  G4 — registration ORDER preserved: in-band source order kill-switch → ai-engine
 *       → autoloop → cliany → oauth → mlx; delegator call sits BEFORE the
 *       loadKillSwitch() boot call and the RESOURCE_TIER block in main.js.
 *  G5 — ctx contract: DATA_DIR never destructured in band; ctx.DATA_DIR ×2;
 *       no bare () => DATA_DIR closure left in band; main.js caller passes the
 *       live getter (get DATA_DIR() { return DATA_DIR; }).
 *  G6 — both files parse (node --check).
 *  G7 — geometry ratchet; thresholds are owned by the assertion below.
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const MAIN = path.join(ROOT, "src", "main.js");
const BAND = path.join(ROOT, "src", "main", "startup-ipc-band.js");
const main = fs.readFileSync(MAIN, "utf8");
const band = fs.readFileSync(BAND, "utf8");

const PRECUT_REF = "701186a8b"; // C525 base (origin/main tip at surgery time)
const ZONE_FIRST_LINE = "// FAIL-SAFE: Kill switch - Boss can disable AI remotely.";
const ZONE_LAST_LINE =
  "registerMlxHandlers(ipcMain, { BrowserWindow, MLXBridge, mlxBridge: () => mlxBridge, IS_APPLE_SILICON, app });";

function precutZone() {
  const orig = execSync(`git show ${PRECUT_REF}:src/main.js`, { cwd: ROOT }).toString().split("\n");
  const a = orig.indexOf(ZONE_FIRST_LINE);
  const b = orig.indexOf(ZONE_LAST_LINE);
  expect(a).toBe(565); // L566
  expect(b).toBe(626); // L627
  return orig.slice(a, b + 1).join("\n");
}

function extractedBody() {
  const lines = band.split("\n");
  const h = lines.findIndex((l) => l.trim() === "} = ctx;");
  const f = lines.findIndex(
    (l) => l.trim() === "return { aiKillSwitch, loadKillSwitch, oauthHandlers: _oauthHandlers };",
  );
  expect(h).toBeGreaterThan(0);
  expect(f).toBeGreaterThan(h);
  return lines.slice(h + 1, f - 1).join("\n");
}

const REBASES = [
  ["./main/ai-kill-switch", "./ai-kill-switch"],
  ["./ipc/ai-engine-handlers.js", "../ipc/ai-engine-handlers.js"],
  ["./ipc/autoloop-abort-handlers", "../ipc/autoloop-abort-handlers"],
  ["./ipc/cliany-ollama-handlers", "../ipc/cliany-ollama-handlers"],
  ["./ipc/integration-oauth-handlers", "../ipc/integration-oauth-handlers"],
  ["./ipc/mlx-handlers", "../ipc/mlx-handlers"],
];

describe("r126 — main.js APP STARTUP IPC band split (C525)", () => {
  it("G1: band is a side-effect-free factory — zero top-level requires", () => {
    const upToFactory = band.slice(0, band.indexOf("module.exports.createStartupIpcBand"));
    expect(upToFactory).not.toMatch(/require\(/);
    expect(band).toContain("module.exports.createStartupIpcBand = function createStartupIpcBand(ctx)");
  });

  it("G2: extracted body is byte-identical to the pinned pre-cut zone modulo documented deltas", () => {
    const zone = precutZone();
    expect(crypto.createHash("sha256").update(zone).digest("hex").slice(0, 16)).toBe("ba14213486ff31e3");
    let norm = zone;
    for (const [a, b] of REBASES) norm = norm.split(a).join(b);
    // [2026-11-22 documented delta 4] The autoloop-abort IPC registration was deleted with deep_work: the channel
    // existed so a renderer card could stop a loop session, and both the card and the engine are gone. The pin is
    // normalised against the REMOVED text so the rest of the band still has to be byte-identical.
    norm = norm
      .split(
        '// ─── AutoLoop Abort (extracted [AME C441]) ────\n' +
          'const { registerAutoloopAbortHandlers } = require("../ipc/autoloop-abort-handlers");\n' +
          'registerAutoloopAbortHandlers(ipcMain);\n\n',
      )
      .join(
        '// ─── AutoLoop Abort — REMOVED 2026-11-22 ────\n' +
          '// The autoloop-abort channel existed so a renderer card could stop a loop session. The card is gone, the engine is\n' +
          '// gone, and a registered IPC channel with no caller is an invitation for the next feature to assume a loop exists.\n\n',
      );
    norm = norm
      .split("getDATA_DIR: () => DATA_DIR,")
      .join("getDATA_DIR: () => ctx.DATA_DIR,")
      .split("getDATA_DIR: () => DATA_DIR }")
      .join("getDATA_DIR: () => ctx.DATA_DIR }")
      .split("} catch (_) {}")
      .join(
        '} catch (err) {\n  console.error("[startup-ipc-band] get-ai-status re-register failed: " + err.message);\n}',
      );
    expect(extractedBody()).toBe(norm);
  });

  it("G3: zone needles gone from main.js; exactly one delegator", () => {
    expect(main).not.toContain("createAiKillSwitch({");
    expect(main).not.toContain("registerMlxHandlers");
    expect(main).not.toContain("registerIntegrationOauthHandlers");
    expect(main).not.toContain('require("./ipc/ai-engine-handlers.js")');
    expect(main.match(/createStartupIpcBand\(/g) || []).toHaveLength(1);
  });

  it("G4: registration order preserved 1:1 (band + delegator position)", () => {
    const order = [
      'require("./ai-kill-switch")',
      'require("../ipc/ai-engine-handlers.js")',
      // [2026-11-22] autoloop-abort-handlers removed with deep_work — the registration no longer exists in the band.
      'require("../ipc/cliany-ollama-handlers")',
      'require("../ipc/integration-oauth-handlers")',
      'require("../ipc/mlx-handlers")',
    ];
    let prev = -1;
    for (const needle of order) {
      const i = band.indexOf(needle);
      expect(i).toBeGreaterThan(prev);
      prev = i;
    }
    const delegator = main.indexOf("createStartupIpcBand({");
    expect(delegator).toBeGreaterThan(-1);
    expect(delegator).toBeLessThan(main.indexOf('const RESOURCE_TIER = "full";'));
    // boot call loadKillSwitch(); lived INSIDE the zone (old L617, between oauth and mlx
    // registrations) and moved VERBATIM with the band — same execution point in module load.
    const boot = band.indexOf("loadKillSwitch();");
    expect(boot).toBeGreaterThan(band.indexOf('require("../ipc/integration-oauth-handlers")'));
    expect(boot).toBeLessThan(band.indexOf('require("../ipc/mlx-handlers")'));
    expect(main).not.toContain("loadKillSwitch();"); // no double-call left in host
  });

  it("G5: DATA_DIR stays a LIVE ctx binding — never destructured, no bare closure", () => {
    const destructure = band.slice(band.indexOf("const {"), band.indexOf("} = ctx;"));
    expect(destructure).not.toContain("DATA_DIR");
    expect(band.match(/ctx\.DATA_DIR/g) || []).toHaveLength(2);
    expect(band).not.toContain("() => DATA_DIR");
    expect(main).toMatch(/get\s+DATA_DIR\(\)\s*\{\s*return\s+DATA_DIR;\s*\}/); // [2026-11-07] ws-tolerant (multi-line reformat)
  });

  it("G6: both files parse (node --check)", () => {
    execSync(`node --check ${JSON.stringify(MAIN)}`, { cwd: ROOT });
    execSync(`node --check ${JSON.stringify(BAND)}`, { cwd: ROOT });
  });

  it("G7: geometry ratchet — main.js and band stay within their ceilings", () => {
    expect(fs.statSync(MAIN).size).toBeLessThanOrEqual(35_300);
    expect(fs.statSync(BAND).size).toBeGreaterThanOrEqual(4_100);
    expect(fs.statSync(BAND).size).toBeLessThanOrEqual(4_400); // [2026-11-22] the removal note left where the autoloop-abort registration was (+68B)
    expect(band.split("\n").length).toBeLessThanOrEqual(95);
  });
});
