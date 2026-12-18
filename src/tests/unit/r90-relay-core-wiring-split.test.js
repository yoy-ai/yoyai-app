/**
 * [AME C88] r90 — relay.js init() tail band -> relay-core-wiring.js
 * FIRST ASYNC FACTORY (band carries 3 awaits; C86/C87 factories were sync).
 * Zone L626-869 @ de1ef878 (244L/12,486B): AI Engine ctor + topics +
 * continuity/crash-recovery + orphan truncation + TokenBudgetManager + nerve
 * system + env OpenAI-key injection + DCI history restore + watcher rebind.
 * relay.js 103,808B/2,078L -> 91,789B/1,840L (drops out of 50KB megafile list).
 * Bonus cleanup: dead head require TokenBudgetManager L48 moved to part (part
 * became its only consumer).
 */
import { describe, test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js"; // [Charles 11:05 pin-hardening]
import { fileURLToPath } from "node:url";
import { assertRelayHostGeometry, CONFIG_HELPERS } from "./helpers/relay-host-geometry.js"; // single owner (relay geometry)

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-core-wiring.js");
const PROBE_F = path.join(REPO, "src/tests/probes/r90-core-wiring-probe.cjs");
const BAK = path.join(REPO, "backups/relay.js.pre-core-wiring-split-20261020.bak");
const relay = fs.readFileSync(RELAY_F, "utf8");
const part = fs.readFileSync(PART_F, "utf8");
const rLines = relay.split("\n");
const pLines = part.split("\n");

describe("r90: relay.js core-wiring extraction (C88, first async factory)", () => {
  test("G1: wiring uniqueness — one require + one awaited .call(this, config, dataDir, _resolveRelayConfig)", () => {
    expect(relay.split('require("./relay-core-wiring")').length - 1).toBe(1);
    expect(relay.split("await wireCoreWiring.call(this, config, dataDir, _resolveRelayConfig);").length - 1).toBe(1);
    expect(part).toContain("async function wireCoreWiring(config, dataDir, _resolveRelayConfig) {");
    expect(part).toContain("module.exports = { wireCoreWiring };");
  });

  test("G2: local lineage replay — BAK geometry + P0 provenance banners (part-content duty: G5)", () => {
    if (!fs.existsSync(BAK)) return; // backups gitignored — local-only lineage
    expect(fs.statSync(BAK).size).toBe(103808); // backup pinned to C87 geometry
    const bakLines = fs.readFileSync(BAK, "utf8").split("\n");
    expect(bakLines.length - 1).toBe(2078);
    const zone = bakLines.slice(625, 869); // L626..L869 (244 lines)
    expect(zone.length).toBe(244);
    expect(zone[0]).toContain("Initialize AI Engine v1.0");
    expect(zone[243].trim()).toBe("}"); // watcher-rebind try close
    // [debt row 5.0 cc61 — 2026-11-18] wireCoreWiring split into single-owner
    // band helpers (#3718), so the "zone = contiguous part lines" premise is
    // gone for good: the dedented anchor (factory header immediately above the
    // zone) and the zone-head/tail digest offsets can never hold again. Part
    // byte drift duty is G5's whole-part sha256 snapshot — the single content
    // pin owner (Charles 11:05 pin-hardening; w1110 C0 retirement precedent;
    // re-pinned in #3718 via YOY_PIN_UPDATE=1). Still pinned HERE because they
    // are behavioural provenance, not bytes: the P0 banners and the opt-in gate
    // must survive ANY future refactor of this file, wherever the bands live.
    expect(part).toContain("[P0 2026-11-01 — HISTORY RESTORE REPLAY]"); // 874b25837 provenance
    expect(part).toContain("[P0 2026-11-01 — BOSS DIRECTIVE: RESTORE IS NOW OPT-IN]"); // ac815be6b provenance
    expect(part).toContain('const _userOptIn = process.env.YOY_HISTORY_RESTORE === "1";'); // opt-in gate
  });

  test("G3: zero residual — zone banners/symbols absent from relay.js, call-site rhythm intact", () => {
    for (const banned of [
      "HISTORY RESTORE: starting",
      "crash detected. Running 7-day recovery",
      "TokenBudgetManager initialized",
      "workspace watcher rebound",
      "AI Engine v1.0 initialized",
      "Universal Failover active",
      "removed orphaned in-progress user message",
      "const tier = config?.tier || config?.accountTier",
      "wireNerveEndpoints(this)",
    ]) {
      expect(relay).not.toContain(banned);
    }
    const cs = relay.split("\n");
    const i = cs.findIndex((l) => l.includes("[AME C88] Core wiring band"));
    expect(i).toBeGreaterThan(0);
    expect(cs[i + 5]).toContain("await wireCoreWiring.call(this, config, dataDir, _resolveRelayConfig);"); // 5 banner comments + call (i+3 banner also mentions the name — full-form pin is precise)
    expect(cs[i + 6].trim()).toBe("} finally {"); // call site sits immediately before init finally
  });

  test("G4: runtime contract — async factory wires core subsystems (subprocess probe)", () => {
    expect(fs.existsSync(PROBE_F)).toBe(true);
    const r = spawnSync(process.execPath, [PROBE_F], {
      cwd: REPO,
      env: { ...process.env, YOY_NO_HISTORY_RESTORE: "1" },
      encoding: "utf8",
      timeout: 30000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("PROBE_OK"); // toContain, not toBe — logger prints to stdout (r89 lesson)
    expect(r.stdout).toContain("PROBE_SEQ=TOPICS,CRASH_RECOVERY,DONE"); // awaits actually awaited, in order
  });

  test("G5: geometry — relay pair-sum pinned; part content pin (sha256)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js
    expect(fs.statSync(path.join(REPO, "src/chatroom/relay-config-helpers.js")).size).toBe(CONFIG_HELPERS.bytes); // r90 pair-sum partner - same owner
    // [2026-11-13 pin-hardening; r39/#2048 + r64/#2054 precedent] part byte-geometry
    // pin (16804B/334L) retired → whole-part sha256 snapshot. Sanctioned refactors
    // re-pin in the SAME PR via YOY_PIN_UPDATE=1. Single content-pin owner for
    // relay-core-wiring.js (w1110 C0 byte-verbatim replay retired same PR).
    expectPinSnapshot("r90-core-wiring-part", snapshotOf(part), {
      context: { note: "whole part file; geometry byte-pin retired same PR" },
    });
  });

  test("G6: part purity — 5 top-level requires; in-zone lazy requires resolve from src/chatroom/", () => {
    const topReq = part.match(/^const .*= require\(/gm) || [];
    expect(topReq.length).toBe(6); // TokenBudgetManager/logger/path/fs/getPath/relay-config-helpers (queue row 4)
    for (const lazy of ["../ai/engine", "./nerve-bus", "./nerve-endpoints"]) {
      expect(() =>
        execSync('node -e "require.resolve(' + JSON.stringify(JSON.stringify(lazy)) + ')"', {
          cwd: path.join(REPO, "src/chatroom"),
          stdio: "pipe",
        }),
      ).not.toThrow();
    }
  });

  test("G7: dual node --check + init-local leakage ban + head retains helpers", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-core-wiring.js", { cwd: REPO, stdio: "pipe" });
    for (const banned of ["configHasLocalModel", "configHasCloudModel", "_loadConfigForApproval", "configOrOptions"]) {
      expect(part).not.toContain(banned); // init() locals must NOT leak into part
    }
    const _cfgHelpers = fs.readFileSync(path.join(REPO, "src/chatroom/relay-config-helpers.js"), "utf8");
    expect(_cfgHelpers).toContain("function _resolveRelayConfig(relay) {"); // C603 re-point: single owner is now relay-config-helpers.js
    expect(relay).toContain('require("./relay-config-helpers")'); // host requires the helper back
    expect(fs.readFileSync(path.join(REPO, "src/chatroom/relay-init-wiring.js"), "utf8")).toContain(
      "const configHasLocalModel",
    ); // C485: init-local moved to relay-init-wiring module
    expect(relay).not.toContain("TokenBudgetManager"); // dead head require removed (moved to part)
  });

  test("G8: async semantics — exactly 3 line-anchored awaits in part body; W50 gate lives in part", () => {
    expect((part.match(/^[ \t]*await /gm) || []).length).toBe(3); // _initTopics / crash snapshot / budget load
    expect(part).toContain('const _channels = _noRestore ? [] : ["desktop", "telegram"];');
    expect(relay).toContain("async init(configOrOptions, dataDir, shared = {})"); // init() still async in head
  });
});
