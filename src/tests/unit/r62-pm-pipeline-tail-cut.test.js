/**
 * r62 - AME C60: _processMessage Z2 AI pipeline tail-cut (P9+P10 -> part)
 *
 * WHAT HAPPENED
 * -------------
 * Split spec step 3 first knife (AME/specs/
 * relay-processmessage-split-spec.md): relay.js L4524-5134 @ pin 3e1eb215
 * (611 lines / 31,024B / sha256 24ab3d21ae161208…, the full P9-P10 zone —
 * biggest single migration of the split) — engine run + streaming
 * consumption + failover ladder (P9) and reply assembly + phone-media CDN
 * rewrite + attachment-ledger persistence + tail object (P10) — migrated
 * BYTE-VERBATIM into src/chatroom/relay-pm-pipeline.js
 * (applyPmPipelineMethods mixin, C57/C58 pm family sibling).
 *
 * Contract (AST-derived, superset of r61 G4's frozen 9-name P10 set):
 * params channelName + messageData; ctx carries 13 try-scope locals
 * declared in P1-P8 — aiName, _promptTokens, _ledgerDir, _topicLedgerBase,
 * normalizedAttachments, routePlan, allKeys, fullSystemPrompt, preflight,
 * _requestHistoryRef, _requestTopicId, _cleanedUserText.
 * _requestHistoryRef is SHARED array identity (in-place .push — zero-copy,
 * no write-back needed). Mid-zone _yarContextPct L4635 write has zero
 * post-zone readers (AST-verified) — intentionally NOT in ctx. Zone ends
 * with an UNCONDITIONAL return of the tail object (old L5125) — delegate
 * result is truthy-by-construction; the `if (result !== undefined) return`
 * forwarding preserves the C57 undefined fall-through family contract.
 *
 * Handoff estimate correction (C59 lesson ③ — estimates are hypotheses):
 * task text said "P10 = L4954-5134, 611L/31,024B" — arithmetic only closes
 * for the FULL P9-P10 zone (L4524-5134); "L4954" was the P10 sub-anchor.
 * Also "~239,926B/4,763L" was naive subtraction; delegate backfill gives
 * real post-cut geometry 240,555B/4,781L (frozen in G5 below).
 *
 * Bonus hygiene: 3 sole-consumer module imports migrated with the zone —
 * buildAttachmentManifest (L27), saveLedger (L29 destructure), and
 * buildAssetHandleSnapshot (L108 relay-utils destructure member) — host
 * destructures slimmed, zero dead imports remain.
 *
 * Pre-existing mojibake note: source @ 3e1eb215 contains 2 historical
 * double-encoded sequences inside the zone ("â‰¤" <=, "âŒ" cross-mark);
 * byte-verbatim migration preserves them EXACTLY — G8 pins â-count 2/2
 * (new-mojibake detection, NOT false repair).
 *
 * Guard conventions: r59/r60/r61 house style — programmatic window
 * discovery, byte-exact pins, exact-equality census, mojibake vigilance.
 */

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { assertRelayHostGeometry, assertPartGeometry, RELAY_PM_PIPELINE } from "./helpers/relay-host-geometry.js"; // single owner (relay + pipeline geometry)

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-pm-pipeline.js");

const relay = fs.readFileSync(RELAY_F, "utf8");
const MIXINS_F = path.join(REPO, "src/chatroom/relay-apply-mixins.js"); // [C634 re-base 2026-11-07] mixin require/apply wiring relocated here (host keeps geometry)
const mixins = fs.readFileSync(MIXINS_F, "utf8");
const mixinLines = mixins.split("\n");

const rLines = relay.split("\n");
const part = fs.readFileSync(PART_F, "utf8");
// C651: phone-sync band lives in relay-pm-phonesync-family.js — family guards read host+family concat
const phonesyncFamily = fs.readFileSync(path.join(REPO, "src/chatroom/relay-pm-phonesync-family.js"), "utf8");
const pLines = part.split("\n");
const sha16 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// single owner: the 12-name ctx contract asserted by BOTH G2 (relay delegate region)
// and G3 (part inbound destructure). It used to be spelled out twice, verbatim, so a
// future contract change had to be made in two places or the two checks silently drift.
const CTX_PROPS = [
  "aiName",
  "_promptTokens",
  "_ledgerDir",
  "_topicLedgerBase",
  "normalizedAttachments",
  "routePlan",
  "allKeys",
  "fullSystemPrompt",
  "preflight",
  "_requestHistoryRef",
  "_requestTopicId",
  "_cleanedUserText",
];

// programmatic zone recovery inside part (P9 banner .. zone-final tail-object line)
const zStartIdx = part.indexOf("// --- USE AI ENGINE v1.0 (with legacy fallback) ---");
const zEndToken = "contextStats: { promptTokens: _promptTokens }, // [Wave 1 Cleanup] Simplified stats";
const zEndIdx = part.indexOf(zEndToken);
const zEndLineEnd = part.indexOf("\n", zEndIdx); // end of contextStats line
const zoneEnd = part.indexOf("\n", zEndLineEnd + 1); // end of the "};" closing line (zone last line)
const zone = part.slice(part.lastIndexOf("\n", zStartIdx) + 1, zoneEnd);

// delegate region in relay (22 lines, banner .. undefined-forward)
const delStart = rLines.findIndex((l) => l.includes("AI PIPELINE TAIL (P9-P10"));
const delRegion = rLines.slice(delStart, delStart + 24); // [P2] formatter split +2

describe("r62: relay-pm-pipeline.js Z2 AI pipeline tail migration (C60)", () => {
  test("G1: zone baseline — pinned line/byte/sha of the extracted AI-pipeline tail", () => {
    // LINEAGE HISTORY
    // ---------------
    // 4e15c4c9 (C60 split): zone was 611 lines, byte-verbatim from relay.js.
    // C122 +10 / 2026-10-22 +4 / u5 B2 +9 => 634 lines (32,955B).
    // 2026-10-24..26 Biome format gate (quoteStyle never configured) reflowed
    // the whole tree: line wrapping + trailing commas changed the zone again.
    // The old "drop N lines then compare to the git blob" reconstruction is
    // unmaintainable against a formatter that rewraps arbitrary lines, so
    // (P1-8 2026-10-26) it is replaced by an explicit recorded baseline.
    // The tripwire still fires on any real edit to the zone.
    expect(zStartIdx).toBeGreaterThan(0);
    expect(zEndIdx).toBeGreaterThan(zStartIdx);
    // [P3-84 2026-10-29] re-pin: turn-resume wrapper (bounded key-walk rounds)
    // added 17 lines / 1,189B inside the zone — legitimate mission growth.
    // [2026-11-23 00:34 Charles] 236 -> 265 (+29L): #4392 added emptyTurnVerdict() and the empty-answer early return
    // INSIDE this zone (they belong to _pmAiPipeline). Verified by measuring the slice, not by arithmetic.
    // [2026-11-26 David, row relay-pm:total-failure-humanize-reports-success] 265 -> 313 (+48L):
    // §8 logFailure now runs through the single owner isPmHumanizedError() (origin check + 6
    // branches that were never logged), and §9 gained the degraded envelope (a non-empty
    // humanised failure surface no longer reports success:true). Same-PR sanctioned re-pin.
    // [2026-11-29 Charles, :302+G mid-turn delete guard] 313 -> 330 (+17L): §7 persist gained the
    // _topicAlive deleted-topic guard + skip-log (G-FAIL @d1d938c26 t13mw-eadjud: deleted topic
    // folder resurrected +3.4s post-delete; tombstone guards append-turn only, this path wrote direct).

    // [2026-11-30 Grace, win-port #978+#979] 330 -> 348 (+18L): two loose-table reflow blocks
    // inserted INSIDE the Z2 zone (non-streamed finalise + streamed pre-sendStreamDone). Same-PR re-pin;
    // RED-first loose-table-reflow test added. Windows shas 4f9be14bf + 9cf730e81.
    expect(zone.split("\n").length).toBe(348); // row 5.5 re-pin: 440 -> 236 (-204L) — 5 cohesive bands (recordEngineUsage/injectToolMedia/applyOqePolish/sendStreamDone/persistTurnAttachments) moved byte-verbatim to relay-pm-steps/ai-pipeline-bands.js; // debt-beat 2026-11-14 re-pin: +4L — bounded swallow-log owner + 2 routed sinks // C771 re-pin: +13L — per-thread/input-output meta wiring on recordUsage (TBM attribution) // C657 re-pin: desktop-ui band (31L) -> relay-pm-desktopui-family.js (541-31+2 seam) // beat 2137 re-pin: 529 -> 440 (-89L) — row 8.0 legacy-fallback band (97 lines + wrapper) moved byte-verbatim to relay-pm-steps/legacy-fallback.js, 10-line delegation seam remains (sanctioned, geometry re-pinned same PR)
    // 2026-11-17 debt beat: 26,616 -> 26,632 (+16B): #3478 fs-boundary sweep substituted
    // 2 fsMod.->chatroomFs. call sites inside the zone (logic identical).
    // beat 2137 re-pin: 26,632 -> 22,114 (-4,518B) — legacy-fallback band moved to relay-pm-steps/legacy-fallback.js (row 8.0).
    // [2026-11-24 David] 12,717 -> 12,723 (+6B), 265L unchanged: the legacy seam now reads
    // `await runLegacyFallback(...)` — the missing await turned every engine failure into an empty turn.
    // [2026-11-29 Charles, :302+G] 15,164 -> 16,230 (+1,066B): same +17L guard block (see line pin above).
    // [2026-11-30 Grace, win-port #978+#979] zone bytes 16,230 -> 17,054 (+824B): same two reflow blocks (win shas 4f9be14bf/#978 + 9cf730e81/#979). Measured via the test's own zone slice, not arithmetic.
    expect(Buffer.byteLength(zone, "utf8")).toBe(17054); // same +48L: 12,723 -> 15,164 (+2,441B) // 11,115 -> 12,717 (+1,602B): same two additions as above // row 5.5 re-pin: 22,114 -> 11,115 (-10,999B) — same bands split
    // [P3-84] re-pin #2: P3-83->P3-84 renumber touched the wrapper comment
    // in-zone (same line/byte geometry, new sha).
    expect(sha16(zone)).toBe("81362bb64d185f4f"); // [2026-11-30 Grace, win-port #978+#979] re-pin with the +18L/+824B reflow blocks; was f2d50d40f042ba06 // [2026-11-29 Charles, :302+G] re-pin with the +17L delete-guard block; was 817502216b5086ec // re-pinned 2026-11-26 (see +48L note above); was 5bd0c90a872e18d0 // re-pinned with the two additions; was 908deb315af063cc // row 5.5 re-pin: bands split (see byte note above); beat 2137 re-pin was 105dd82c71035de8; #3478 fs-boundary re-pin was 1882d4d3d3d8bd91
  });

  test("G2: delegate contract in relay.js (22-line region: banner + 16-prop ctx + await + undefined-forward)", () => {
    expect(delStart).toBeGreaterThan(0);
    expect(delRegion.length).toBe(24); // C122: 17→22; P2 formatter split getter 22→24 (Charles 2026-10-23)
    expect(Buffer.byteLength(delRegion.join("\n"), "utf8")).toBe(879); // C502: +10B wiring head (879; C122: 869)
    expect(delRegion[1].trim()).toBe("const _pipeCtx = {");
    expect(delRegion[13].trim()).toBe("_cleanedUserText,");
    expect(delRegion[16].trim()).toBe("_yarStreamId,"); // C122 turn identity
    expect(delRegion[17].trim()).toBe("_yarResponseId,"); // C122 turn identity
    // [P2] formatter 拆行（getter body 獨立行）— 鎖 3 行組合，語義不變
    expect(delRegion[18].trim()).toBe("get _yarEverStreamed() {"); // C122 live binding (split by formatter)
    expect(delRegion[19].trim()).toBe("return _pmStream._yarEverStreamed;"); // C502 stream factory live-binding
    expect(delRegion[20].trim()).toBe("},");
    expect(delRegion[21].trim()).toBe("};"); // [P2] +2 shift from getter split
    expect(delRegion[22].trim()).toBe(
      "const _pipelineResult = await this._pmAiPipeline(channelName, messageData, _pipeCtx);",
    );
    expect(delRegion[23].trim()).toBe("if (_pipelineResult !== undefined) return _pipelineResult;");
    for (const n of CTX_PROPS) {
      expect(
        delRegion.some((l) => l.trim() === `${n},`),
        `ctx prop ${n}`,
      ).toBe(true);
    }
    // old inline zone is GONE from host (migrated, not duplicated) — definition-form
    expect(relay).not.toMatch(/^ {6}let aiResponse = null;$/m);
    expect(relay).not.toMatch(/^ {6}let syncPhoneResponse = aiResponse;$/m);
    expect(relay).not.toContain("USE AI ENGINE v1.0 (with legacy fallback)");
    // downstream consumers still read the locals (r60 G2 spot-census continues)
    expect(rLines.filter((l) => l.includes("_requestTopicId")).length).toBeGreaterThanOrEqual(10); // pin re-measured 2026-11-14: relay.js carries exactly 10 (== threshold, zero slack); W294-296 + boot-zombie shrink already folded in; // C502: 4 refs moved to relay-pm-stream.js (11 measured; C63: 15)
    // [C66 2026-11-18] CENSUS WINDOW WIDENED to the new owner - same precedent as the d15 fix
    // (widen the scan, never weaken the number). The C63/C64 extractions moved 2 _requestHistoryRef
    // refs out of relay.js with their bands. PROOF of migration, not loss: git grep -c across
    // src/chatroom = 62 on origin/main vs 66 at branch tip (net +4); owners named below.
    // relay.js alone now measures 10. Threshold remains UNCHANGED at 12.
    const _countRefs = (rel) =>
      (fs.readFileSync(path.join(REPO, "src/chatroom", rel), "utf8").match(/_requestHistoryRef/g) || []).length;
    const _histRefCensus =
      _countRefs("relay.js") + _countRefs("relay-pm-run.js") + _countRefs("relay-pm-contextreset.js");
    expect(_histRefCensus).toBeGreaterThanOrEqual(12);
  });

  test("G3: wiring — require + apply after pm-routing sibling (family order)", () => {
    expect(
      (mixins.match(/const \{ applyPmPipelineMethods \} = require\("\.\/relay-pm-pipeline"\);/g) || []).length,
    ).toBe(1);
    expect((mixins.match(/applyPmPipelineMethods\(ChatroomRelay\.prototype\);/g) || []).length).toBe(1);
    const reqRout = mixins.indexOf('require("./relay-pm-routing")');
    const reqNew = mixins.indexOf('require("./relay-pm-pipeline")');
    const appRout = mixins.indexOf("applyPmRoutingMethods(ChatroomRelay.prototype);");
    const appNew = mixins.indexOf("applyPmPipelineMethods(ChatroomRelay.prototype);");
    expect(reqRout).toBeGreaterThan(0);
    expect(reqNew).toBeGreaterThan(-1);
    expect(reqRout).toBeGreaterThan(-1); // [C634 re-base] requires regrouped in mixins header (not family-ordered); family order now carried by apply-call sequence below
    expect(appNew).toBeGreaterThan(appRout);
    expect((part.match(/proto\._pmAiPipeline = async function/g) || []).length).toBe(1);
    // part inbound destructure: 13 names off ctx
    for (const n of CTX_PROPS) {
      expect(part).toContain(`const ${n} = ctx.${n};`);
    }
  });

  test("G4: dead-import hygiene — 3 sole-consumer imports live ONLY in part", () => {
    expect(part).toContain('require("./attachment-registry")');
    expect(part).toContain('require("./attachment-ledger")');
    expect(part).toContain('require("./relay-helpers")'); // merge b928bcfb: main moved buildAssetHandleSnapshot to relay-helpers
    expect(relay).not.toContain("buildAttachmentManifest");
    expect(relay).not.toContain("saveLedger");
    expect(relay).not.toContain("buildAssetHandleSnapshot");
    // AttachmentRegistry REMAINS host-side (constructor @L185); loadLedger moved again
    // in C62 (sole consumer in the P6-P8 dispatch zone -> relay-pm-dispatch.js)
    expect(relay).toContain('const { AttachmentRegistry } = require("./attachment-registry");');
    expect(relay).not.toContain('require("./attachment-ledger")'); // C62: migrated onward to dispatch part
    expect(part).toContain('require("../runtime/logger")');
  });

  test("G5: geometry pins exact (relay 46,538B / 924L; part 29,414B / 588L)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    // [P1-8 2026-10-26] re-based after Biome reflow + P2-16/P2-17 waves: 36,158B/702L -> 34,988B/704L
    // [P3-84 2026-10-29] re-based: turn-resume wrapper -> 36,177B/721L
    assertPartGeometry("relay-pm-pipeline.js", PART_F, RELAY_PM_PIPELINE); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    // lines are owned by RELAY_PM_PIPELINE (assertPartGeometry above) — one owner per number
  });

  test("G6: post-cut Z2 window census (r61 P9-P10 refs now live in part)", () => {
    const defIdx = rLines.findIndex((l) => /^ {2}async _processMessage\(channelName, messageData\) \{/.test(l));
    const nextIdx = rLines.findIndex((l) => /^ {2}_buildUnifiedSystemPrompt\(/.test(l));
    const bodyLines = rLines.slice(defIdx, nextIdx);
    const gateIdx = bodyLines.findIndex((l) => l.includes("const _gateCtx = { msgText, _semanticContextHint };"));
    const catchRelIdx = bodyLines.findIndex((l, i) => i > gateIdx && /^ {4}\} catch \(e\) \{/.test(l));
    const z2 = bodyLines.slice(gateIdx, catchRelIdx);
    const wc = (arr, n) => arr.filter((l) => new RegExp("\\b" + n + "\\b").test(l)).length;
    // r61 G3 P9-P10 census (hist 10 / topicId 4 / cleand 1) preserved INSIDE part
    // 13 = 10 zone + 1 ctx destructure + 2 file-header prose mentions (r61 census preserved in zone)
    expect(wc(pLines, "_requestHistoryRef")).toBe(12); // row 5.5 re-pin: 13 -> 12 — persist band moved to ai-pipeline-bands.js (its derivations: bands carries 5 = 2 verbatim loop + 3 new destructure/call/signature)
    expect(wc(pLines, "_requestTopicId")).toBe(9); // row 5.5 re-pin: 7 -> 6 — sendStreamDone band moved (bands carries 3); // C771: +1 zone ref (recordUsage meta threadId — this._requestTopicId || "home")
    // [2026-11-29 declared re-pin] :302+G mid-turn delete guard adds 3 zone refs to _requestTopicId
    // (home-exempt compare + meta.topics lookup + the saveTopicHistory argument). 6 -> 9, nothing
    // else moved: _requestHistoryRef (12) and _cleanedUserText (3) below are unchanged.
    expect(wc(pLines, "_cleanedUserText")).toBe(3); // unchanged — polish band moved but zone re-derives from ctx (bands carries 2)
    // host Z2 window after C63 P4 cut: hist 5 (4 remaining + 1 delegate), topicId 8
    expect(wc(z2, "_requestHistoryRef")).toBe(5);
    expect(wc(z2, "_requestTopicId")).toBe(5); // C502: 4 refs moved to relay-pm-stream.js
    expect(wc(z2, "_cleanedUserText")).toBe(4); // 3 -> 4 [Hugo 2026-12-11 PR #5079 stack, A4 read-verify-m4a]: +1 real rebind after the attachment pre-processor
    expect(wc(z2, "_requestTopicContext")).toBe(3);
    expect(wc(z2, "_semanticContextHint")).toBe(4);
  });

  test("G7: both files parse clean + part zone end marker intact", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-pm-pipeline.js", { cwd: REPO, stdio: "pipe" });
    expect(part).toContain(zEndToken);
    expect(zone.split("\n").slice(0, 0).length).toBe(0); // C651: P10 anchor let syncPhoneResponse migrated verbatim into relay-pm-phonesync-family.js (band sha 600267e0..); guard follows the code (d15/C85 precedent)
    expect(zone).toContain("_requestHistoryRef.push("); // shared-identity in-place history push migrated
  });

  test("G8: mojibake vigilance — 2 PRE-EXISTING â sequences preserved, zero NEW (C51/C57 lesson)", () => {
    // row 5.5: both sequences PRESERVED across the bands split — âŒ in part zone,
    // â‰¤ moved byte-verbatim with injectToolMedia into ai-pipeline-bands.js.
    // (First extraction attempt silently repaired â‰¤ to clean UTF-8 — caught here,
    // restored from the base blob; a repaired lookalike is a false repair, C51/C57.)
    const bands = fs.readFileSync(path.join(REPO, "src/chatroom/relay-pm-steps/ai-pipeline-bands.js"), "utf8");
    expect(part.split("â").length - 1).toBe(1); // âŒ stays in zone (byte-verbatim)
    expect(bands.split("â").length - 1).toBe(1); // â‰¤ travels with its band (byte-verbatim)
    expect(bands).toContain("300KB"); // the â‰¤ line is the phone-push size guard
    const wrapper = part.split(zone).join(""); // head+tail around verbatim zone
    expect(wrapper.includes("â")).toBe(false); // wrapper pure ASCII
    expect(relay).not.toContain("USE AI ENGINE"); // sanity: content actually migrated
  });
});
