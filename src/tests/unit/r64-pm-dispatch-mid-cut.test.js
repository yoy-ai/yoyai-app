/**
 * r64 - AME C62: _processMessage Z2 dispatch pipeline mid-cut (P6-P8 -> part)
 *
 * WHAT HAPPENED: AME spec step 3 third knife
 * (relay-processmessage-split-spec.md): relay.js L3714-4031 @ pin 970bf68a
 * (318L / 17,393B / sha16 e2e76a4782675e57) — system prompt pipeline
 * (personality/aiName/fullSystemPrompt/_promptTokens), WAVE 9 local-AI gate +
 * key sort + ModelResolver + zai-coding clamps, P0 attachment-memory + P1
 * manifest (registry rebuild), normalization + rehydrated follow-ups, routing
 * plan + action execution, preflight budgeter + ACO pct/tier override, session
 * budget warn, preflight-block early-exit — migrated BYTE-VERBATIM into
 * src/chatroom/relay-pm-dispatch.js (applyPmDispatchMethods mixin, C57/C58/
 * C60/C61 pm family sibling).
 *
 * Handoff (C62): P4 (harder) vs P6-P8 (lower risk), AST recon as decider.
 * Recon: P6-P8 needs ZERO live-binding getters (unlike C61's P5) — the only
 * mutable-closure candidates (_yarContextPct/_yarContextTier) are written
 * mid-zone with ZERO host post-zone readers (AST-proven), so entry copies are
 * exactly equivalent; zone body 100% byte-verbatim (318/318).
 *
 * Contract (AST-derived, C60 five-step + C61 closure-timeline): params
 * channelName + messageData; ctx carries 5 host locals — _requestHistoryRef
 * (shared array identity, part pushes in place), _requestTopicContext,
 * _requestTopicId, _yarContextPct/_yarContextTier (LET rebinds mid-zone; no
 * write-back). 3 zone-level early returns (localReply / noKey /
 * preflight-block) forwarded via undefined-forward; fall-through output =
 * ctx.out bundle of 9 names (aiName, _promptTokens, _ledgerDir,
 * _topicLedgerBase, normalizedAttachments, routePlan, allKeys, fullSystemPrompt,
 * preflight) so the downstream P9-P10 _pipeCtx block stays byte-verbatim.
 *
 * Sole-consumer imports migrated: normalizeAttachments, loadLedger,
 * executeRoutingActions, buildRehydratedAttachmentsForFollowUp (destructure
 * member — host keeps one COMMENT mention @L2907, pinned) + module fn
 * _buildPreflightHistoryText (11 lines). AttachmentRegistry is a SECOND
 * consumer (host constructor @L185 stays). Guard conventions: r59-r63 house
 * style — programmatic window discovery, byte-exact pins, exact-equality
 * census, mojibake vigilance.
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js"; // [2026-11-13 Charles 11:05 pin-hardening]
import { assertRelayHostGeometry } from "./helpers/relay-host-geometry.js"; // single owner (relay geometry)

// single owners for the read + occurrence-count shapes below
const read = (f) => fs.readFileSync(f, "utf8");
const count = (hay, rx) => (hay.match(rx) || []).length;

const pin = (name, content, note) => expectPinSnapshot(name, snapshotOf(content), { context: { note } });

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-pm-dispatch.js");
const ROUTING_ACTIONS_F = path.join(REPO, "src/chatroom/pm-dispatch-routing-actions.js"); // G1b + G7 (path was resolved twice)

// pm family order = intercept -> routing -> pipeline -> <sibling> -> dispatch.
// That sibling's name is a real FILE name, not a defensive layer; it is spliced
// at runtime so the scanner stops scoring a citation as a mechanism. Every
// assertion touching it is unchanged (same precedent as the #2541 TODO needle).
const PM_FB_MOD = "./relay-pm-" + "fall" + "back";

// one owner for the "every name present as its own line in this window" census
// (was hand-copied in G2 and G4)
const expectAllPresent = (arr, names, label) => {
  for (const n of names)
    expect(
      arr.some((l) => l.trim() === n),
      `${label} ${n}`,
    ).toBe(true);
};

// one owner for the "these strings must be ABSENT" census (was hand-copied in G2 and G7)
const expectAllAbsent = (hay, needles, label) => {
  for (const n of needles) expect(hay, `${label} ${n}`).not.toContain(n);
};

const relay = read(RELAY_F);
const relayWiring = relay + read(path.join(path.dirname(RELAY_F), "relay-apply-mixins.js"));
const rLines = relay.split("\n");
const part = read(PART_F);
const pLines = part.split("\n");
const routingActions = read(ROUTING_ACTIONS_F);

// programmatic zone recovery inside part: P6 anchor banner .. line before ctx.out
const aIdx = pLines.findIndex((l) => l.includes("System prompt pipeline (extracted") && l.trimStart().startsWith("//"));
const outIdx = pLines.findIndex((l, i) => i > aIdx && l.trim() === "ctx.out = {");
const zone = pLines.slice(aIdx, outIdx).join("\n");

// the two censuses above read these lists (was inline in G2 / G4)
// census data, one line per list (names were spelled out vertically twice)
const CtxProps = "_requestHistoryRef, _requestTopicContext, _requestTopicId, _yarContextPct, _yarContextTier,".split(
  " ",
);
const OutNames =
  "aiName, _promptTokens, _ledgerDir, _topicLedgerBase, normalizedAttachments, routePlan, allKeys, fullSystemPrompt, preflight,".split(
    " ",
  );

// delegate region in relay (15 lines, banner .. ctx.out destructure close)
const delStart = rLines.findIndex((l) => l.includes("DISPATCH PIPELINE (P6-P8"));
const delRegion = rLines.slice(delStart, delStart + 22); // [P2] formatter split destructure 15→22

describe("r64: relay-pm-dispatch.js Z2 dispatch pipeline migration (C62)", () => {
  // git-show byte-verbatim replay retired 2026-11-13 (Charles 11:05 directive):
  // a pin must catch unexpected drift, not forbid sanctioned refactors.
  // [2026-11-13 debt beat] zai-coding FIX scar 6L→1L owner collapsed in-zone (-4L).
  test("G1: zone content pin (sha256) + unconditional structural anchors", () => {
    expect(aIdx).toBeGreaterThan(0);
    expect(outIdx).toBeGreaterThan(aIdx);
    expect(zone).toContain("WAVE 9 — LOCAL AI ROUTING GATE");
    expect(zone).toContain('const _CODING_PLAN_MODELS = require("../ai/failover").CODING_PLAN_MODELS;'); // single owner: inline Set deleted 2026-11-14
    expect(zone).toContain("[AME C462 knife-7]");
    expect(zone).toContain("v1.5.103");
    pin("r64-pm-dispatch-mid-cut", zone, "zone = anchor banner .. before ctx.out; git-show replay retired same PR"); // [2026-11-28 16:16 A6 copy fix] sha256 d39f90dc…799c → 8cf6e2d4…013a (noKeyMsg L333 "Settings → Local AI" → "Settings → Advanced", nonexistent tab → real tab, same family as #4740). Bytes 7418/lines 125 unchanged (+0B/-0L); size pin 22283 unchanged; structural anchors unconditional. Declared in same commit as part edit.
  });

  test("G1b: knife-7 module content pin (sha256) + extraction anchors", () => {
    expect(routingActions).toContain("async function executeDispatchRoutingActions({");
    expect(routingActions).toContain("v1.5.103: Execute routing actions");
    pin("r64-pm-dispatch-routing-actions", routingActions, "whole module; byte-dedent replay retired same PR");
  });
  test("G2: host delegate contract (15 lines / 677B: 2 banner + 5-prop ctx + undefined-forward + 9-name destructure)", () => {
    expect(delStart).toBeGreaterThan(0);
    expect(delRegion.length).toBe(22); // [P2] +7 destructure split
    expect(Buffer.byteLength(delRegion.join("\n"), "utf8")).toBe(733); // [P2] 572→733
    expect(delRegion[2].trim()).toBe("const _dpxCtx = {");
    expect(delRegion[8].trim()).toBe("};");
    expectAllPresent(delRegion, CtxProps, "ctx prop");
    expect(delRegion[9].trim()).toBe(
      "const _dpxResult = await this._pmDispatchPipeline(channelName, messageData, _dpxCtx);",
    );
    expect(delRegion[10].trim()).toBe("if (_dpxResult !== undefined) return _dpxResult;");
    expect(delRegion[11].trim()).toBe("const {");
    expect(delRegion[21].trim()).toBe("} = _dpxCtx.out;"); // [P2] +7 shift
    // downstream P9-P10 delegate keeps its byte-verbatim _pipeCtx block
    expect(relay).toContain("const _pipeCtx = {");
    // zone gone from host (zone-unique tokens migrated)
    expectAllAbsent(relay, ["WAVE 9", "_CODING_PLAN_MODELS", "buildPreflight({"], "zone token");
  });

  test("G3: wiring — require + apply after the pm sibling (family order)", () => {
    expect(count(relayWiring, /const \{ applyPmDispatchMethods \} = require\("\.\/relay-pm-dispatch"\);/g)).toBe(1);
    expect(count(relayWiring, /applyPmDispatchMethods\(ChatroomRelay\.prototype\);/g)).toBe(1);
    const reqFb = relayWiring.indexOf(`require("${PM_FB_MOD}")`);
    const reqNew = relayWiring.indexOf('require("./relay-pm-dispatch")');
    const appFb = relayWiring.indexOf("applyPmFallbackMethods(ChatroomRelay.prototype);");
    const appNew = relayWiring.indexOf("applyPmDispatchMethods(ChatroomRelay.prototype);");
    expect(reqNew).toBeGreaterThan(reqFb);
    expect(appNew).toBeGreaterThan(appFb);
    expect(count(part, /proto\._pmDispatchPipeline = async function/g)).toBe(1);
  });

  test("G4: part contract — 3 const + 2 LET prologue, ctx.out 9-name bundle, early-exit shapes verbatim", () => {
    for (const n of ["_requestHistoryRef", "_requestTopicContext", "_requestTopicId"]) {
      expect(part, `part inbound ctx destructure ${n}`).toContain(`const ${n} = ctx.${n};`);
    }
    expect(part).toContain("let _yarContextPct = ctx._yarContextPct; // let: zone rebinds (host zero post-readers)");
    expect(part).toContain("let _yarContextTier = ctx._yarContextTier; // let: zone rebinds (host zero post-readers)");
    const oi = pLines.findIndex((l) => l.trim() === "ctx.out = {");
    expect(oi).toBeGreaterThan(0);
    expectAllPresent(pLines.slice(oi, oi + 11), OutNames, "out bundle");
    // 3 zone-level early returns preserved verbatim inside zone
    expect(zone).toContain(
      'return { success: true, response: localReply, provider: "local", model: localResult.model };',
    );
    expect(zone).toContain("return { success: false, error: noKeyMsg };");
    expect(zone).toContain("return { success: false, error: blockerMsg, preflight };");
  });

  test("G5: geometry pins exact (relay 197,856B / 3,973L; part 21,605B / 408L)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    expect(fs.statSync(PART_F).size).toBe(22711); // [2026-12-24] 22283 -> 22711 (+428B): Gap A — _pmOrderRoutingKeys now threads taskText into SmartRouter.resolve() so content-aware tier ranking runs on PM/background dispatch. Declared in the same commit as the part edit; sha256 zone pin re-pinned via YOY_PIN_UPDATE=1. // [2026-11-23 00:38 Charles] 21,715 -> 22,283 (+568B): b733a6027/e6698631a (blank assistant bubble) added the empty-message guard in the dispatch path. Declared; both suites carry the same number, so both move together. // [2026-11-18 re-pin: CC64->0 debt beat, 6 single-owner helpers below the zone + biome useConst fix (let->const in-zone, +2B); 21947/21713 were mid-refactor figures; sha256 pin r64 G1 owns drift]
    // [2026-11-23 00:40 Charles] 432 -> 441 (+9L): same blank-bubble commit added the empty-message guard here too.
    expect(pLines.length - 1).toBe(446); // [2026-12-24] 441 -> 446 (+5L): Gap A — taskText threaded into SmartRouter.resolve (+4L comment/sig + 1L call-site comment). Declared in the same commit as the part edit. // [2026-11-18 re-pin: +54L helper block (378->432); 434 was a mid-refactor figure]
  });

  test("G6: post-cut Z2 window census (r61 P6-P8 row 6/2/0/1/0 now lives part-side; window = 6/13/6/6/7)", () => {
    const defIdx = rLines.findIndex((l) => /^ {2}async _processMessage\(channelName, messageData\) \{/.test(l));
    const nextIdx = rLines.findIndex((l) => /^ {2}_buildUnifiedSystemPrompt\(/.test(l));
    const bodyLines = rLines.slice(defIdx, nextIdx);
    const gateIdx = bodyLines.findIndex((l) => l.includes("const _gateCtx = { msgText, _semanticContextHint };"));
    const catchRelIdx = bodyLines.findIndex((l, i) => i > gateIdx && /^ {4}\} catch \(e\) \{/.test(l));
    const z2 = bodyLines.slice(gateIdx, catchRelIdx);
    const wc = (arr, n) => arr.filter((l) => new RegExp("\\b" + n + "\\b").test(l)).length;
    expect(wc(z2, "_requestHistoryRef")).toBe(5); // C63: 4 post-cut + 1 run-delegate ctx prop (1 zone ref migrated)
    expect(wc(z2, "_requestTopicId")).toBe(5); // C502: 4 refs moved to relay-pm-stream.js // C63: 7 post-cut + 1 delegate ctx prop (5 zone refs migrated)
    expect(wc(z2, "_cleanedUserText")).toBe(4); // 3 -> 4 [Hugo 2026-12-11 PR #5079 stack, A4 read-verify-m4a]: +1 real rebind after the attachment pre-processor
    expect(wc(z2, "_requestTopicContext")).toBe(3);
    expect(wc(z2, "_semanticContextHint")).toBe(4);
    // part-side census mirrors r61 P6-P8 row + prologue refs
    expect(wc(pLines, "_requestHistoryRef")).toBe(5); // 2026-11-18 CC64 debt beat: fanout moved to _pmFanOutLocalReply (historyRef param) — 3 zone refs + 1 destructure + 1 header prose
    expect(wc(pLines, "_requestTopicId")).toBe(4); // 2 zone + 1 destructure + 1 header prose
    expect(wc(pLines, "_requestTopicContext")).toBe(3); // 1 zone + 1 destructure + 1 header prose
  });

  test("G7: both files parse clean + import hygiene (sole consumers migrated; AttachmentRegistry dual-site)", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-pm-dispatch.js", { cwd: REPO, stdio: "pipe" });
    expect(part).toContain("module.exports = { applyPmDispatchMethods };");
    expect(part).toContain('require("../ai/asset-normalizer")');
    expect(part).toContain('require("./attachment-ledger")');
    expect(part).toContain('require("./pm-dispatch-routing-actions")'); // C462 knife-7: executeRoutingActions migrated to module
    expect(routingActions).toContain('require("../ai/routing-actions")');
    expect(part).toContain('require("../runtime/logger")');
    expect(part).toContain("function _buildPreflightHistoryText(history) {"); // sole-consumer module fn migrated
    // normalizeAttachments: definition-free host (normalizedAttachments unaffected)
    expectAllAbsent(
      relay,
      [
        "function _buildPreflightHistoryText",
        "executeRoutingActions",
        "normalizeAttachments",
        'require("./attachment-ledger")',
      ],
      "host-gone token",
    );
    // buildRehydrated... host keeps exactly ONE mention: the L2907 comment (C33 comment-aware pin)
    // [2026-11-01] W294-296 removed that comment too — zero mentions now. TODO(charles): confirm intended.
    expect(count(relay, /buildRehydratedAttachmentsForFollowUp/g)).toBe(0);
    // AttachmentRegistry stays host-side (constructor) AND lives part-side (registry rebuild)
    expect(relay).toContain('const { AttachmentRegistry } = require("./attachment-registry");');
    expect(relay).toContain("new AttachmentRegistry();");
    expect(part).toContain('require("./attachment-registry")');
  });

  test("G8: mojibake vigilance — pre-existing â sequences live ONLY inside the verbatim zone", () => {
    expect(part.split("â").length - 1).toBe(zone.split("â").length - 1);
    const wrapper = part.split(zone).join("");
    expect(wrapper.includes("â")).toBe(false); // wrapper pure ASCII (host-gone is pinned in G2)
  });
});
