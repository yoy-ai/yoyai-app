/**
 * r92 - AME C476: relay.js dead method removal (classifyOperationalWriteIntent)
 *
 * WHAT HAPPENED
 * -------------
 * relay.js carried a 203-line class method `classifyOperationalWriteIntent`
 * (L740-942, banner-to-close-brace) — a pure text classifier that scored
 * ZERO call sites after the C55-C62 _processMessage decomposition carried
 * its callers away into mixins. Evidence at kill time (2026-10-31):
 *   - repo-wide grep (no node_modules/dist/backups): exactly 1 hit = the
 *     definition itself; zero dynamic-string dispatch variants
 *     ("OperationalWriteIntent" survives only in backups/*.bak)
 *   - git log -S "classifyOperationalWriteIntent": last touch 2026-09-13
 *     (8c0c51ff3, cascade fix) — 48 days untouched
 *   - no test anywhere referenced the symbol
 *
 * Surgery @ C476: removed 203 lines (incl. the stale trailing NOTE comment
 * about the removed stub — _executeScheduledTask itself lives intact in
 * relay-scheduled-tasks.js). File went 95,129B / 1,912 lines ->
 * 86,494B / 1,709 lines. node --check OK. Full suite unchanged green.
 *
 * Guard conventions: r57 house style — dead-zone-UNIQUE negative tokens,
 * byte-exact ceiling pins, boundary and mixin-wiring integrity checks.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, test, expect } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const SCHED_F = path.join(REPO, "src/chatroom/relay-scheduled-tasks.js");

const src = fs.readFileSync(RELAY_F, "utf8");
const sched = fs.readFileSync(SCHED_F, "utf8");
const bytes = fs.statSync(RELAY_F).size;
// AME f303 (2026-11-06): the config-resolver + failure-classifier family moved
// VERBATIM into relay-config-helpers.js, so the anti-deletion invariant is now
// host + extracted helper bytes (the old relay-only floor dated from a 46-49KB
// relay and had been red on main since the C508/C598/C601 cuts).
const HELPERS_F = path.join(REPO, "src/chatroom/relay-config-helpers.js");
const helpersSrc = fs.readFileSync(HELPERS_F, "utf8");
const combinedBytes = bytes + fs.statSync(HELPERS_F).size;
const combinedLines = src.split("\n").length - 1 + helpersSrc.split("\n").length - 1;
const lineCount = src.split("\n").length - 1; // wc -l convention

describe("r92: relay.js dead method removal (C476 classifyOperationalWriteIntent)", () => {
  test("G1: dead method fully gone (unique dead-zone tokens)", () => {
    // The method name must not exist anywhere in the live file — not even in
    // comments. C476's removal erased both the definition and its lineage note.
    expect(src.includes("classifyOperationalWriteIntent")).toBe(false);
    // Unique dead-zone banner fragments (only lived inside the 203L block)
    expect(src.includes("Enhanced task pattern to match")).toBe(false);
    expect(src.includes("Enhanced subtask pattern")).toBe(false);
    expect(src.includes("compound sentence — scan for MULTIPLE file role")).toBe(false);
    expect(src.includes("fileRolesNamed")).toBe(false);
    // Dynamic-string dispatch guard: the symbol fragments stay absent too
    expect(src.includes("OperationalWriteIntent")).toBe(false);
  });

  test("G2: byte-exact ceiling pin — post-cut lineage (86,494B / 1,709L)", () => {
    // Ceiling: the file may shrink further (more dead code found) but NEVER
    // grow back past the C476 post-cut mark without a deliberate review.
    expect(bytes).toBeLessThanOrEqual(55612); // C502 re-pin (stream family cut, 65,989->55,612B; C485: 65,989 ceiling)
    expect(lineCount).toBeLessThanOrEqual(1297); // C485 re-pin (init-wiring cut, 1,709 -> 1,385L)
    // And it must not have been hollowed out by accident either
    expect(combinedBytes).toBeGreaterThan(38329); // [2026-11-22 Charles] AutoLoop surface deleted (#4324, −875B relay.js). Measured 38,377B (33,480 + 4,897 helpers); floor lowered 38,768→38,329 keeping the 48B slack. Sanity floor only — the exact host geometry is owned by helpers/relay-host-geometry.js. // C66 2026-11-18 re-pin: catch-family band + pre-AI gate -> relay-pm-catchfamily.js / relay-slash-commands.js; measured 38,816B (relay.js 33,919 + helpers), floor keeps the same 48B slack as the C65 pin (39,400 floor / 39,448 measured). STALE-PIN DRIFT, not regression: delta -632B == relay.js delta exactly, helpers untouched; was 39,400 C65 floor (40,900 -> 39,448B); // C603 re-pin 2026-11-06: helper family out; floor = relay.js + relay-config-helpers.js // C598 re-pin: unified-prompt band -> relay-pm-unifiedprompt-family.js (50,918->49,498B) // pin already refreshed 2026-11-01 — W294-296 + boot-zombie fix shrank relay.js (51652B now); counters were stale on BOTH platforms; // C502 post-cut: 55,612B (C485: 69,369B) // C508 re-pin 2026-11-02: ACO band → relay-pm-aco.js (db0cd414c) — 51,652B→50,918B / 1,033L→1,022L verbatim cut // C601 re-pin 2026-11-03: user-intake band -> relay-pm-userintake-family.js (49,367->46,109B / 984->917L verbatim cut)
  });

  test("G3: removal site healed — abortCurrentMission band moved to relay-mission-methods.js (C491)", () => {
    // C491 moved the band into its own mixin; relay.js cut site must read:
    //   ...config-methods note -> RECEIVE banner -> _processMessage
    // and the mixin must carry the verbatim band (abort fan-out + 5s kill window).
    const a = src.indexOf("  abortCurrentMission() {");
    expect(a).toBe(-1); // band is out of relay.js now
    const mixinSrc = fs.readFileSync(__dirname + "/../../chatroom/relay-mission-methods.js", "utf8");
    expect(mixinSrc.indexOf("proto.abortCurrentMission = function () {")).toBeGreaterThan(-1);
    expect(mixinSrc.includes("this._missionKilled = true;")).toBe(true);
    expect(mixinSrc.includes("5000")).toBe(true);
    const recvBanner = src.indexOf("// RECEIVE message from any channel -> process with AI -> broadcast response");
    expect(recvBanner).toBeGreaterThan(-1);
    const pm = src.indexOf("  async _processMessage(channelName, messageData) {", recvBanner);
    expect(pm).toBeGreaterThan(-1);
    // No stray classifier remnants between the RECEIVE banner and _processMessage
    const between = src.slice(recvBanner, pm);
    expect(between.includes("activeTask")).toBe(false);
    expect(between.includes("activeBlocker")).toBe(false);
    expect(between.includes("fileRole")).toBe(false);
  });

  test("G4: stale NOTE comment gone with the cut; _executeScheduledTask alive in its mixin", () => {
    // The removed block's trailing note referenced the old stub location;
    // the mixin owns the real implementation and must stay untouched.
    expect(src.includes("defined below (YAR.run-powered scheduled execution)")).toBe(false);
    expect(sched.includes("_executeScheduledTask = async function")).toBe(true);
  });

  test("G5: mixin wiring intact — 21 apply* calls still land on the prototype (C491 added mission-methods)", () => {
    const APPLY_MIXINS_F = fs.readFileSync(__dirname + "/../../chatroom/relay-apply-mixins.js", "utf8");
    const applies = (src + "\n" + APPLY_MIXINS_F).match(/^[ \t]*apply[A-Za-z]+\(ChatroomRelay/gm) || []; // C603 re-point: apply* wiring lives in relay-apply-mixins.js since #530
    expect(applies.length).toBe(32); // C66 2026-11-18: +applyPmCatchFamilyMethods (31 -> 32, one new mixin = exactly +1); C65: +applyPmPresenceMethods (30 -> 31); C64: +applyPmContextResetMethods (29 -> 30); C63-fanout 2026-11-18: +applyPmFanoutMethods (28 -> 29); C603 re-pin 2026-11-06: host 4 + relay-apply-mixins.js 24 (the 21-mixin band from #530 was never counted here) // C601: +applyPmUserIntakeMethods // C598: +applyPmUnifiedPromptMethods // C508: +applyPmAcoMethods // geometry pin already refreshed 2026-11-01 — W294-296/boot-zombie shrank+rewired relay (stale on both platforms); // C490: +applyDesktopNotifyMethods; C491: +applyMissionMethods // C599: +applyPmTransparencyMethods
  });
});
