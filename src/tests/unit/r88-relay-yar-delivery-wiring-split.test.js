// r88 — relay.js YAR delivery wiring band extraction guards (AME C86, HugoDay 2026-10-20)
// Zone: init() L447-914 @ 820d03fc (468L/24,351B) — onFileSaved chain, universal
// channel file push, Discord multipart. Extracted as factory wireYarDelivery.call(this)
// (C72/C75 lineage) — NOT a prototype mixin (wiring statements, not methods).
// Guards follow code: C50/C85 doctrine (geometry + lineage + content + purity + probe).
// C321 (2026-10-25): G2 byte-verbatim replay retired — part evolved legally post-C86
// (1c6a4a51 P0 import fix, d8c48ed4 W4 documents, f8b6f63b P2-15 guards; 386/468
// lines drifted). G2 rebased to origin census + survival anchors (C87/C88/P2-15 precedent).
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { assertRelayHostGeometry } = require("./helpers/relay-host-geometry.js"); // single owner (relay geometry)
const { expectPinSnapshot, snapshotOf } = require("./helpers/pin-snapshot.js"); // single owner (sha256 content pin)

const REPO = path.join(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-yar-delivery-wiring.js");
const BAK = path.join(REPO, "backups/relay.js.pre-yar-delivery-split-20261020.bak");
const relay = fs.readFileSync(RELAY_F, "utf8");
const part = fs.readFileSync(PART_F, "utf8");
const rLines = relay.split("\n");
const INIT_F = path.join(REPO, "src/chatroom/relay-init-wiring.js"); // AME C485: C86/C87 call sites live here now
const initSrc = fs.readFileSync(INIT_F, "utf8");
const iLines = initSrc.split("\n");

describe("r88: relay.js YAR delivery wiring extraction (C86)", () => {
  test("G1: wiring uniqueness — exactly one require + one .call(this) invocation", () => {
    expect(relay.split('require("./relay-yar-delivery-wiring")').length - 1).toBe(0); // C485: require moved to relay-init-wiring.js
    expect(initSrc.split('require("./relay-yar-delivery-wiring")').length - 1).toBe(1);
    expect((relay + initSrc).split("wireYarDelivery.call(this);").length - 1).toBe(1); // C485: cross-file exactly-once
    expect(part).toContain("function wireYarDelivery() {");
    expect(part).toContain("module.exports = { wireYarDelivery };");
  });

  test("G2: lineage ledger — origin census frozen at C86 + survival anchors in live part (C321 rebase)", () => {
    if (!fs.existsSync(BAK)) return; // backups gitignored — local-only lineage
    // ORIGIN CENSUS (immutable): the C86 extraction geometry, frozen forever.
    const bakLines = fs.readFileSync(BAK, "utf8").split("\n");
    const zone = bakLines.slice(446, 914); // L447..914
    expect(zone.length).toBe(468);
    expect(zone[0]).toContain("// Wire up file-saved callback so relay can push files to phone");
    expect(zone[467]).toBe("        }");
    // SURVIVAL ANCHORS: zone lineages that MUST remain in the live part after all
    // post-cut legal evolution (P0 import fix / W4 documents / P2-15 guards).
    // Full code forms only — never bare-word counts (knife lesson 5th gen).
    expect(part).toContain("logger.debug(`[Relay] 📁 File ready: ${fileName}"); // W4-era template form
    expect(part).toContain('wins[0].webContents.send("tool-file-ready", {'); // desktop IPC push
    expect(part).toContain("this._recordRichCardForHistory?.({"); // v1.5.214 re-hydration record
    expect(part).toContain("targetToken: this.yoyLinkRef.registeredDevices[0].token"); // phone push target
    expect(part).toContain('logger.debug("[Relay] File delivery callback error:", e.message);'); // terminal catch
    // zone-only helpers must live in part (ties into G3 zero-residual)
    expect(part).toContain("isTempOrLockName");
    expect(part).toContain("_richDocExts");
  });

  test("G3: zero residual — zone banners/calls absent from relay.js, call site present", () => {
    expect(relay).not.toContain("Wire up file-saved callback so relay can push files to phone");
    expect(relay).not.toContain("isTempOrLockName"); // zone-only helper moved to part (2026-10-15 FIX body)
    expect(relay).not.toContain("_richDocExts"); // zone-only rich-card ext set moved to part
    expect(relay).not.toContain("delivery-guard"); // zone-only require moved to part
    expect(initSrc).toContain("[AME C86] YAR delivery wiring band extracted"); // C485: banner moved with band
    // surrounding rhythm intact (inside relay-init-wiring.js): YAR ctor close -> C86 banner -> factory call -> catch
    const i = iLines.findIndex((l) => l.includes("wireYarDelivery.call(this);"));
    expect(i).toBe(431); // [re-pin 2026-11-24 14:21, security:approval-key-write-read-drift MERGED, delta MEASURED not computed] -1L vs main (432): this branch rewrote the inline _trustScopeKey so it applies ONE rule shared with src/shared/approval-scope-tools.buildApprovalScopeKey (scope by the family field when present, otherwise by the canonical key-sorted serialization of the whole args object, never a bare toolName). That collapsed the old command/browser/mcp/file branches into one shared closure _canonicalArgsKey(), so this call site moved UP one line: file net 661->660. Measured by running this suite on the merged tree and reading "expected 431 to be 432". Nothing removed from relay-yar-delivery-wiring.js (G2 sha pin unchanged). Rhythm i-1 / i+1 / i+2 re-verified at the new index. Was 432 (main #4591 pin). // [re-pin 2026-11-24 13:52, Charles fleet beat — MAIN WAS RED] TWO undeclared deltas closed: (a) +14L #4565 (08137c3db) hoisted _browserScoped + _isScopeRequiredTool above both call sites and did NOT re-pin (the 10:30 re-pin stopped at #4555), so r88/r89 failed on origin/main at 772fcd445 (measured: 2 failed | 12 passed); (b) +1L this commit adds read_file_chunk to _FILE_SCOPED_TOOLS. Both NEW wiring, nothing moved out of relay-yar-delivery-wiring.js. Rhythm re-verified after the shift: i-1 lineage line, i+1 Debt-31.1 banner, i+11 catch — unchanged. Was 417. fix(security) "Always Allow" on read_file_chunk persisted a BARE name, granting every file path — the tool was missing from the argument-scoped file family although block-run.js classes it read-only like read_file. Change is one new element line in the _FILE_SCOPED_TOOLS set (relay-init-wiring.js), i.e. NEW wiring, nothing removed from relay-yar-delivery-wiring.js. Rhythm re-verified: i-1 lineage line, i+1 Debt-31.1 banner, i+11 catch — unchanged. Was 417. // [re-pin 2026-11-24 10:30, #4551/#4553/#4555] +131L above the C86 call site without following this guard: the approval-scope security wave added _trustScopeKey + browser/mcp arg scoping to relay-init-wiring.js (3f86fd8ac +53/-4 file-path scope, 3df87298a +33 exact-command scope, b0799548b +49 URL/mcp-args scope; net +131). Classified via git show on all three: every added line is the scoped trust key/lookup wiring above both call sites — nothing was removed from relay-yar-delivery-wiring.js (G2 sha snapshot green) and G3's zero-residual banners still pass, so this is NEW wiring, not residue. Rhythm re-verified at the new index: i-1 lineage line, i+1 Debt-31.1 banner, i+11 catch — unchanged. Was 286. // [re-pin 2026-11-23 18:55, #4480] +26L in relay-init-wiring.js without following this guard: fix(relay) "'Always Allow' took effect only after restart (stale in-memory approvedTools)" inserted the _freshApprovedTools() owner above the C86 call site (+28/-2, net +26). Classified via git show fb5c28cda: one new closure reading approvedTools from the persisted dataDir config, with its 8-line rationale comment, plus 2 call-site lines swapped in _approvalCallback (snapshot read -> fresh-disk-wins). ALL NEW wiring, no counterpart lines moved out of relay-yar-delivery-wiring.js (G2 hash green). Rhythm re-verified at the new index: i-1 lineage line, i+1 Debt-31.1 banner, i+11 catch — unchanged. Was 260. // [re-pin 2026-11-22 06:1x full-suite beat] #4315 (192aeaf8a, debt 31.1 pending-sdk-config — save-api-keys pre-init queue) landed +11L in relay-init-wiring.js without following this guard: +1L module-top require takeAndApplyPendingSdkConfig, +10L pending-apply block immediately AFTER the C86 call site (comment 4L + const 1L + if/else 5L), all NEW wiring not residue (no counterpart lines moved out of relay-yar-delivery-wiring.js; part hash G2 still green). Rhythm re-based: catch no longer i+1, see assert below. Was 259. // [re-pin 2026-11-20 08:14 debt beat] d1681fe6f (w1110 lane-a: 11 true-silent catches -> noteOnce single owner) landed +2L above the call site; guard not followed at merge — stale-pin repair per #3880 precedent; twin r89 pin re-paired same mode by #4185. Classified line-by-line via git show d1681fe6f: hunk1 +1L genuine new call site (require once-log noteOnce — old private Map bounded-counter mechanism DELETED, nothing folded); hunk2 +4L owner-rewrite comment -3L counter body = net +1. All NEW wiring, not residue. Was 257. // [debt beat 2026-11-19 07:5x re-pin] +12L: PR #3862 (987402269, w1116 empty-catch->bounded log, 22:26) merged AFTER the 2380cf035 re-pin (20:47) without following this guard. Classified line-by-line via git show 987402269: module-top +3L (_hitlTrailWarned bounded-once owner) + HITL approval-trail catch net +9L (catch(_){} -> once-only console.warn), ALL above the call site, ALL NEW behaviour (moved-but-left-behind ruled out: #3862 touches only relay-init-wiring.js; no counterpart lines in relay-yar-delivery-wiring.js or relay.js). Rhythm asserts (i-1/i+1) unchanged. Was 245. // [HITL FIX 2026-11-18 port of window #790] +39L: _loadConfigForApproval phantom-read fix + modal warn trail before call site. Was 206. // [debt beat 2026-11-17 13:18] -2L: _nonFatal owner +9L at module top, approval double-defense callers -7L, midnight-brief comment -1L net; call-site rhythm (i-1/i+1 asserts) unchanged // [row L333 2026-11-17] +1L: chatroom-fs require added at module top; guard not followed at merge. Was 208. // [C970 re-pin 2026-11-12] 27d544c13 morning-briefing scheduler wiring landed +15L above this call site; guard not followed at merge. Was 192 (L193). [C485 re-base]
    expect(iLines[i - 1]).toContain("byte-verbatim body). Lineage: C72/C75 factory pattern.");
    // [re-base 2026-11-22] #4315 inserted the Debt-31.1 pending-config apply block
    // between the C86 call site and the catch — rhythm re-pinned to the new shape
    // (first line after call = pending-apply banner; catch at +11, unchanged text).
    expect(iLines[i + 1]).toContain("// [Debt 31.1 2026-11-22] Acceptance (i)");
    expect(iLines[i + 11]).toBe("      } catch (e) {");
  });

  test("G4: runtime contract — factory registers onFileSaved, null-yar safe, idempotent", () => {
    const { wireYarDelivery } = require(PART_F);
    expect(typeof wireYarDelivery).toBe("function");
    const fake = { yar: { toolExecutor: {} } };
    wireYarDelivery.call(fake);
    expect(typeof fake.yar.toolExecutor.onFileSaved).toBe("function");
    wireYarDelivery.call({}); // null-yar guard — no throw
    wireYarDelivery.call({ yar: {} }); // yar without toolExecutor — no throw
    wireYarDelivery.call(fake); // idempotent re-entry
    expect(typeof fake.yar.toolExecutor.onFileSaved).toBe("function");
  });

  test("G5: geometry exact — relay.js via geometry owner; part via sha256 content snapshot", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js - do NOT re-pin per-suite
    // [beat 2026-11-17T2040] part byte pin + line pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). Two hand-spelled comparisons (fs.statSync().size and
    // pLines.length - 1) each owned a private copy of the same fact and each needed its own
    // manual re-pin — they drifted twice (C769, then 3784c6da5 key-truth +446B/+8L merged
    // without a re-pin) and the stale pair sat red until the 13:05 beat. A byte/line pair also
    // cannot see a same-length substitution; bytes + lines + sha256 can. Re-pin a sanctioned
    // refactor in the SAME PR via YOY_PIN_UPDATE=1; structural guards G1-G4/G6-G8 stay
    // unconditional, so updating this snapshot can never silence them.
    expectPinSnapshot("r88-relay-yar-delivery-wiring-part", snapshotOf(part), {
      context: {
        retires: "inline byte pin (fs.statSync(PART_F).size = 25953) + line pin (pLines.length - 1 = 533)",
        file: "src/chatroom/relay-yar-delivery-wiring.js",
      },
    });
  });

  test("G6: part purity — 3 top-level requires (electron/path/logger), lazy in-zone requires resolve from src/chatroom/", () => {
    const topReq = part.match(/^const .* = require\([^)]*\);$/gm) || [];
    expect(topReq.length).toBe(3);
    expect(part).toContain('const { BrowserWindow } = require("electron");');
    expect(part).toContain('const path = require("path");');
    expect(part).toContain('const logger = require("../runtime/logger");');
    for (const m of part.matchAll(/require\("(\.[^"]*)"\)/g)) {
      const p = m[1];
      const resolved = path.join(path.dirname(PART_F), p);
      const base = resolved.replace(/\.(js|cjs|mjs|json)$/, "");
      expect(
        [resolved, base + ".js", base + ".cjs", base + ".mjs", base + ".json", path.join(resolved, "index.js")].some(
          fs.existsSync,
        ),
      ).toBe(true);
    }
  });

  test("G7: dual node --check + zero init() local leakage (config/tier banned in part)", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-yar-delivery-wiring.js", { cwd: REPO, stdio: "pipe" });
    for (const banned of ["configHasLocalModel", "configHasCloudModel", "_loadConfigForApproval", "configOrOptions"]) {
      expect(part).not.toContain(banned); // init() locals must NOT appear in part
    }
    // `config`/`tier` only allowed in comments (this.config is fine — word-boundary check on bare local)
    const bare = part.replace(/\/\/.*$/gm, "").match(/(?<![\w$.])config(?![\w$])/);
    expect(bare).toBe(null);
    const bareTier = part.replace(/\/\/.*$/gm, "").match(/(?<![\w$.])tier(?![\w$])/);
    expect(bareTier).toBe(null);
  });
});
