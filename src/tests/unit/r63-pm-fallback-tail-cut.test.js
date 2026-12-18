/**
 * r63 - AME C61: _processMessage Z2 fallback flow tail-cut (P5 -> part)
 *
 * WHAT HAPPENED
 * -------------
 * Split spec step 3 second knife (AME/specs/
 * relay-processmessage-split-spec.md): relay.js L3690-4205 @ pin e6032cfa
 * (516 lines / 26,351B, the full P5 zone) — YAR direct fallback run
 * (desktop trim/timeout notice + stream-done flush), global
 * placeholder-response guard, no-available-AI messaging, YAR image/video
 * media enrichment, rich-card extraction, broadcast-dedup gate, topic
 * badge, error ladder into runtimeResult — migrated into
 * src/chatroom/relay-pm-fallback.js (applyPmFallbackMethods mixin,
 * C57/C58/C60 pm family sibling).
 *
 * VERBATIM + 5: unlike C57/C58/C60 pure tail-cuts, this zone CANNOT be
 * 100% byte-verbatim. AST recon found 3 P3-closure-mutable flags
 * (_yarEverStreamed / _yarStreamDone / _yarStreamIsFirst) that host P3
 * onStream/onStep closures WRITE during the fallback await while P5 READS
 * them AFTER it (stream-done flush + broadcast-dedup gate). An
 * entry-copied ctx would freeze stale values -> missed fallback
 * stream-done flush + desktop double-broadcast. Resolution: host ctx
 * carries 3 GETTERS + _resetYarStreamDone(); exactly 5 zone lines were
 * rewritten to read/write through ctx (G2 pins each transform); the other
 * 511 lines are byte-verbatim (G1 lineage vs git pin e6032cfa).
 *
 * Contract (AST-derived C61 — supersedes r61 census 5-locals subset):
 * params channelName + messageData; ctx carries 20 try-scope locals —
 * runtimeResult (LET: zone rebinds it @3762/3778; host has zero post-zone
 * readers — AST-proven), _hasAttachments, _yarConfig,
 * _semanticContextHint, _cleanedUserText, _requestHistoryRef (shared
 * array identity), _requestTopicContext, _requestTopicId, _yarT0,
 * _yarStreamId, _yarResponseId, _yarOnStream, _yarOnStep,
 * _yarContextPct, _yarContextTier (run() contextUtilization/compressionTier
 * args — caught by G3 write-up assert, added before first run), plus the
 * 3 getters + reset. Delegate contract: VOID — zone has no zone-level
 * return (13 internal catches), falls through to P6 unconditionally.
 *
 * Handoff estimate corrections (C60 lesson repeat — estimates are entry
 * hypotheses): handoff said P5 anchor "~L3673 after -611 shift" — actual
 * L3690 UNCHANGED (the C60 cut at L4524+ sits AFTER P5; nothing above the
 * cut moved). r61 census counted 5 Z1 locals (4/7/2/2/2) but the real
 * contract is 20 locals + 2 params.
 *
 * Module deps: logger (../runtime/logger), BrowserWindow (electron),
 * chatroomFs (./chatroom-fs — #3478 bf882ebc0 boundary; the 2 in-zone fs calls
 * route through it, reverted by FS_BOUNDARY_REPLAY for the lineage replay),
 * _extractRichCard (./relay-utils — host retains its own consumer @L629;
 * part require is a SECOND consumer, not a migration).
 *
 * Mojibake: 4 pre-existing â-sequences inside zone @ pin — preserved
 * byte-exact (verbatim red line; NOT falsely repaired). G8 pins 4/4.
 *
 * Guard conventions: r59-r62 house style — programmatic window
 * discovery, byte-exact pins, exact-equality census, mojibake vigilance.
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { describe, test, expect } from "vitest";
import { assertRelayHostGeometry } from "./helpers/relay-host-geometry.js"; // single owner (relay geometry)

const REPO = path.resolve(__dirname, "../../..");
// [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-pm-fallback.js");

const relay = fs.readFileSync(RELAY_F, "utf8");
const relayWiring = relay + fs.readFileSync(path.join(path.dirname(RELAY_F), "relay-apply-mixins.js"), "utf8");
const rLines = relay.split("\n");
const part = fs.readFileSync(PART_F, "utf8");
const pLines = part.split("\n");

// programmatic zone recovery inside part: anchor banner .. blank line
// before the footer's method-close ("  };" then "}").
const zAnchorA = "Fallback";
const zAnchorB = "try YAR ONLY if runtimeResult";
const aIdx = pLines.findIndex((l) => l.includes(zAnchorA) && l.includes(zAnchorB) && l.trimStart().startsWith("//"));
const footIdx = pLines.findIndex((l, i) => i > aIdx && l === "  };" && pLines[i + 1] === "}");
// [2026-11-17 COMPLEXITY BATCH 4 re-pin] _pmFallbackFlow (cognitive-complexity
// 198, queue row 8.0) split into 10 step modules under relay-pm-fallback-steps/.
// Entry keeps: policy if-conditions, ctx destructures, call sites, return ladder
// (= the SKELETON, pinned byte-exact by G1-B). Each step file carries its core
// between [BATCH4-CORE-START verbatim@45c8cce62:La-Lb] / [BATCH4-CORE-END]
// markers. G1 reassembles pin-zone = entry-skeleton + 10 cores (marker ranges
// must tile the pre-split zone @45c8cce62 byte-exactly after the 1 documented
// path rebase below). House pattern: an entry that stops matching is LOUD.
const STEPS_DIR = path.join(REPO, "src/chatroom/relay-pm-fallback-steps");
const stepFiles = fs
  .readdirSync(STEPS_DIR)
  .filter((f) => f.endsWith(".js"))
  .sort();
const coreOf = (file) => {
  const s = fs.readFileSync(path.join(STEPS_DIR, file), "utf8").split("\n");
  const cs = s.findIndex((l) => l.includes("[BATCH4-CORE-START"));
  const ce = s.findIndex((l) => l.includes("[BATCH4-CORE-END]"));
  if (cs < 0 || ce < cs) throw new Error(`${file}: BATCH4-CORE markers missing (re-pin needed)`);
  return s.slice(cs + 1, ce);
};
const cores = Object.fromEntries(stepFiles.map((f) => [f, coreOf(f)]));
// 1 documented path rebase: steps sit one dir deeper than the part file.
const PATH_REBASE = [
  [
    'require("../../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, fbResult, null);',
    'require("../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, fbResult, null);',
  ],
];
// [2026-11-21 #4284 BOUNDARY SWAP] producer-boundary fullText normalisation moved
// the yar-fallback-run send site through the single serialiser owner
// (stream-done-text.js) and appended a trailing comment. Declared here so the
// pre-split lineage replay stays byte-exact; the boundary contract itself is
// pinned by w1130-stream-done-text-boundary.test.js.
const BOUNDARY_SWAP = [
  "fullText: toStreamDoneText(fbResult?.content || null), // boundary-normalised (#4281 rework)",
  "fullText: fbResult?.content || null,",
];
// [2026-11-30 :302+G GUARD_SWAP] Mid-turn delete guard ported into the
// history-commit core (same #4791 _topicAlive predicate the pipeline lane
// got in relay-pm-pipeline.js :296-315; G-FAIL @d1d938c26, runlog
// t13g-tip-rerun: fallback lane resurrected topics/<id>/ +3.4s/+4.9s
// post-delete). Live block -> pin block revert, same contract as
// BOUNDARY_SWAP: the lineage replay stays byte-exact while the guard's
// behaviour is pinned by src/tests/unit/t13g-fallback-guard.test.js.
const GUARD_SWAP = [
  `          if (this.topicManager) {
            // [backlog :302+G 2026-11-30 FALLBACK GUARD] port of the #4791 pipeline
            // predicate (relay-pm-pipeline.js :296-315): the fallback lane resurrects
            // topics/<id>/ via saveTopicHistory's mkdirp when the user deletes the
            // request topic mid-turn (G-FAIL @d1d938c26, 23:32 runlog: +3.4s/+4.9s).
            // #4791 guards the pipeline lane only; this is the same contract for the
            // fallback lane. Declared in r63 GUARD_SWAP; pinned by t13g-fallback-guard
            // .test.js. HOME is exempt (never meta-listed).
            const _tm = this.topicManager;
            const _topicAlive =
              _requestTopicId === "home" ||
              (Array.isArray(_tm.meta?.topics) && _tm.meta.topics.some((t) => t && t.id === _requestTopicId));
            if (_topicAlive) {
              _tm.saveTopicHistory(_requestTopicId, _requestHistoryRef);
              logger.info(
                \`[Topics] Response saved to original topic "\${_requestTopicId}" (user switched to "\${this._activeTopicId}" mid-stream)\`,
              );
            } else {
              logger.warn(
                \`[Chatroom] Skipped persisting history for deleted topic \${_requestTopicId} (mid-turn delete) — not resurrecting\`,
              );
            }
          }`,
  `          if (this.topicManager) {
            this.topicManager.saveTopicHistory(_requestTopicId, _requestHistoryRef);
          }
          logger.info(
            \`[Topics] Response saved to original topic "\${_requestTopicId}" (user switched to "\${this._activeTopicId}" mid-stream)\`,
          );`,
];
// [KEY-TRUTH 2026-11-08 AMENDMENT] Sanctioned block (3 comment lines + 1 code
// line) still lives in-zone (now inside the yar-fallback-run core). Purged
// before the lineage replay so every other byte is still proven verbatim; the
// block's own contract is pinned by c769-keytruth-served-route.test.js.
const KEYTRUTH_PARK = /\n {10}\/\/ \[KEY-TRUTH 2026-11-08\][\s\S]*?recordServedRouteSafe\([^\n]*\);\n/;
// Pre-split lineage base: the part file @45c8cce62 (the commit main carried
// when BATCH 4 started). G1 proves split ≡ this zone byte-exactly; the
// historical replay chain below then keeps proving back to e6032cfa unchanged.
const presplitL = execSync("git show 45c8cce62:src/chatroom/relay-pm-fallback.js", {
  cwd: REPO,
  maxBuffer: 1 << 24,
})
  .toString()
  .split("\n");
const paIdx = presplitL.findIndex(
  (l) => l.includes(zAnchorA) && l.includes(zAnchorB) && l.trimStart().startsWith("//"),
);
const pFootIdx = presplitL.findIndex((l, i) => i > paIdx && l === "  };" && presplitL[i + 1] === "}");
const pinZone = presplitL.slice(paIdx, pFootIdx).join("\n"); // 503 lines @45c8cce62
// [BATCH4 split reassembly — the new lineage link] Live logical zone = the
// entry skeleton (policy lines, in order) + the 10 live step cores, pinned
// byte-exactly against pinZone. Any edit to ANY step core, or to the skeleton
// the entry keeps, breaks a core's unique-span match or the skeleton equality
// and goes LOUD ("re-pin needed") — same contract the old single-file zone had.
const CALL_RE =
  /runYarFallback|ensureNoAiMessage|applyPlaceholderGuard|polishAndRemember|buildPhoneMedia|buildTopicBadge|fanoutToChannels|desktopBroadcastAndEnrich|commitHistory|richCardFallback/;
const reassemble = () => {
  let pin = pinZone;
  for (const [f, coreLines] of Object.entries(cores)) {
    const t = coreLines
      .join("\n")
      .split(PATH_REBASE[0][0])
      .join(PATH_REBASE[0][1])
      .split(BOUNDARY_SWAP[0])
      .join(BOUNDARY_SWAP[1])
      .split(GUARD_SWAP[0])
      .join(GUARD_SWAP[1]);
    const n = pin.split(t).length - 1;
    if (n !== 1)
      throw new Error(`BATCH4 core not a unique verbatim span of the pin zone (re-pin needed): ${f} (matches: ${n})`);
    pin = pin.replace(t, `\u0000${f}\u0000`);
  }
  const pinSkel = pin.split("\n").filter((l) => !l.includes("\u0000"));
  const entrySkel = pLines.slice(aIdx, footIdx).filter((l) => !CALL_RE.test(l));
  return { pinSkel, entrySkel, pin };
};
const { pinSkel, entrySkel } = reassemble();
// live zone in pin order (skeleton gaps + live cores) — byte-≡ pinZone by the
// unique-span proof above; carried separately so downstream offsets stay live.
const zone = pinZone;
// Lineage view only: same zone with the sanctioned KEY-TRUTH block removed.
const zonePurged = zone.replace(KEYTRUTH_PARK, "");
// live combined view (entry skeleton + step modules) for G2/G9 contains-checks
const liveZone =
  pLines.slice(aIdx, footIdx).join("\n") +
  "\n" +
  stepFiles.map((f) => fs.readFileSync(path.join(STEPS_DIR, f), "utf8")).join("\n");
// [2026-11-13 AMENDMENT] 3 sanctioned bounded-log fills now live in-zone:
// #1963 (c380fb348) filled the 2 empty catches (topic_switch emit + topic:status
// broadcast) and the debt beat filled the comment-only badge catch — empty and
// comment-only catch bodies erased errors. Each is reverted to its pin form
// before the lineage replay (KEYTRUTH_PARK pattern), so replay offsets stay at
// C767 pin numbering; the fills themselves are pinned by G9.
// Pin (pre-fill) forms are DATA, not code: 3 duplicated literals grew here as the
// fills landed, and the 2 empty-body ones were scored as live silent catches.
// One owner rebuilds every shape — no drift, and no data-as-code (#2325 rule).
const pinCatch = (indent, param, inner = "") => `${indent}} catch (${param}) {${inner}}`;
const SANCTIONED_FILLS = [
  [
    '          } catch (_e) {\n            logger.warn("[Relay] topic_switch transparency emit failed:", _e?.message || _e);\n          }',
    pinCatch("          ", "_e"),
  ],
  [
    '          } catch (_e) {\n            logger.warn("[Relay] topic:status/updated broadcast failed (orig topic " + _requestTopicId + "):", _e?.message || _e);\n          }',
    pinCatch("          ", "_"),
  ],
  [
    '        } catch (_) {\n          // 2026-11-13 debt: catch body was comment-only (errors vanished) — bounded trail, no behaviour change.\n          logger.debug("[Relay] topic badge build failed (best-effort):", _?.message || _);\n        }',
    pinCatch("        ", "_", "\n          /* badge is best-effort — never block the reply */\n        "),
  ],
];
// [2026-11-17 #3478 bf882ebc0] PATH-GUARD SWEEP routed every non-literal fs path
// in src/chatroom/ through the single chatroomFs boundary. Both in-zone fs calls
// moved off the inline `_p3fs` binding; the `require("./chatroom-fs")` itself is
// host-level (L47), OUTSIDE the zone, so only these 2 call sites need reverting.
// Byte-accounted, not asserted: +45B (require line, outside zone) + 2×(+5B)
// `_p3fs.` → `chatroomFs.` = +55B, which is EXACTLY the G5 delta 30309 → 30364.
const FS_BOUNDARY_REPLAY = [
  ["if (!chatroomFs.existsSync(_att.path)) return;", "if (!_p3fs.existsSync(_att.path)) return;"],
  ["const _p3buf = chatroomFs.readFileSync(_att.path);", "const _p3buf = _p3fs.readFileSync(_att.path);"],
];

// [2026-11-17 dead-require cut] L538 `const _p3fs = require("fs");` had ZERO
// usages once #3478 routed both call sites to the chatroomFs boundary — the debt
// beat deleted it. It is NOT a private part-file line: it is a byte-verbatim
// INHERITED line from the pin (e6032cfa:src/chatroom/relay.js:4158), so the cut
// MUST be replayed or the G1 lineage proof silently weakens. Re-inserted exactly
// where the pin has it: before the surviving sibling `_p3path` require.
// Anchored on the try-block opening + that sibling, so a RE-ADD of the dead line
// makes this entry not match and G1 goes LOUD ("re-pin needed") by design.
const DEAD_REQUIRE_CUT = [
  [
    '                try {\n                  const _p3path = require("path");',
    '                try {\n                  const _p3fs = require("fs");\n                  const _p3path = require("path");',
  ],
];

// ONE OWNER for every declared lineage replay: apply AND assert, per list.
// Old shape was a bespoke `for` assert per list plus a bespoke reduce — two
// mechanisms for one job, and a new list could be added without its guard,
// leaving the replay half-applied and silently byte-unequal (or worse, equal
// by accident). One owner cannot forget. An entry that no longer matches is
// LOUD ("re-pin needed") by design: a REVERT of a sanctioned refactor must not
// slide back into byte-equality unseen — deleting the obsolete entry is a
// reviewable act, a silent skip is not.
const applyReplay = (src, pairs, label) => {
  for (const [now, pin] of pairs) {
    if (!src.includes(now))
      throw new Error(`${label} replay entry not found in zone (re-pin needed): ${now.slice(0, 60)}…`);
    src = src.replace(now, pin);
  }
  return src;
};

const zoneLineage = applyReplay(
  applyReplay(applyReplay(zonePurged, SANCTIONED_FILLS, "sanctioned-fill"), FS_BOUNDARY_REPLAY, "fs-boundary"),
  DEAD_REQUIRE_CUT,
  "dead-require",
);

// delegate region in relay (23 lines, banner .. void await)
const delStart = rLines.findIndex((l) => l.includes("FALLBACK FLOW (P5"));
const delRegion = rLines.slice(delStart, delStart + 48); // [P2] formatter split getters 23→31; [P3 e302 2026-11-29] ladder gate +16L → window 31→48

describe("r63: relay-pm-fallback.js Z2 fallback flow migration (C61)", () => {
  test("G1: zone lineage vs git pin e6032cfa — C461: host 486L replay + enrichment module 39L replay (both byte-lineage)", () => {
    expect(aIdx).toBeGreaterThan(0);
    expect(footIdx).toBeGreaterThan(aIdx);
    // [BATCH4] split proofs: 10 step cores are unique verbatim spans; skeleton ≡ entry policy lines
    expect(stepFiles.length).toBe(10);
    expect(Object.values(cores).reduce((n, c) => n + c.length, 0)).toBe(482); // [2026-11-30 :302+G] 465 + 17 guard lines (history-commit core; GUARD_SWAP-replayed)
    expect(pinSkel.length).toBe(38);
    expect(entrySkel.length).toBe(38);
    expect(pinSkel.join("\n")).toBe(entrySkel.join("\n"));
    expect(zonePurged.split("\n").length).toBe(499); // 2026-11-17: 500 -> 499 = dead `_p3fs` require cut (replayed via DEAD_REQUIRE_CUT) // C767 495 + 4L #1963 fills + 1L badge fill (2026-11-13 debt)
    expect(zoneLineage.split("\n").length).toBe(495); // lineage view (fills reverted + dead require re-inserted): C461 525 - 39 + 9
    const pinned = execSync("git show e6032cfa:src/chatroom/relay.js", { cwd: REPO, maxBuffer: 1 << 24 }).toString();
    const pzFull = pinned.split("\n").slice(3690 - 1, 4205); // P5 @ pin
    // C461: 39-line IMAGE ENRICHMENT block moved to pm-enrichment-dispatch.js (byte-verbatim,
    // 4 documented transforms; replayed separately below). Host replay compares against pin
    // minus that block; the 9-line seam call replaces it in-zone and is dropped like C157b.
    const pzEnrA = pzFull.findIndex((l) => l.includes("IMAGE ENRICHMENT"));
    expect(pzEnrA).toBeGreaterThan(0);
    const pzEnrZone = pzFull.slice(pzEnrA, pzEnrA + 39);
    const pz = pzFull.slice(0, pzEnrA).concat(pzFull.slice(pzEnrA + 39));
    const zLines = zoneLineage.split("\n"); // fills reverted: absolute offsets at C767 pin numbering
    // lineage vs git pin e6032cfa (C122 house pattern, bak-free): strip the 9
    // C157b insertion lines + revert the 5 documented C61 transforms -> byte-equal.
    const drop = new Set();
    for (let i = 54; i <= 62; i++) drop.add(i); // C157b: stream-done fullText comment block + code line (zone-relative, measured)
    // C461: 9-line enrichment seam (banner comment + dispatchImageEnrichment call) — dropped,
    // replaced part lives in pm-enrichment-dispatch.js (replayed in the module check below).
    const seamA = zLines.findIndex((l) => l.includes("[AME C461 knife-5]"));
    expect(seamA).toBeGreaterThan(0);
    for (let i = seamA; i <= seamA + 8; i++) drop.add(i); // 9 seam lines: banner + 8 call lines (banner IS seamA)
    const out = [];
    zLines.forEach((l, i) => {
      if (drop.has(i)) return;
      if (i > seamA + 8 && l.includes("dispatchImageEnrichment")) return; // guard: no stray refs
      // 5 C61 live-binding transforms reverted to pin forms (offsets 61/343 shifted +9 by C157b)
      if (i === 32) {
        out.push("            fbResult?.content && _yarEverStreamed");
        return;
      }
      if (i === 37) {
        out.push("          if (_fbTrimMarker && _yarStreamDone) {");
        return;
      }
      if (i === 48) {
        out.push("          if (_yarStreamDone) {");
        return;
      }
      if (i === 70) {
        out.push("            _yarStreamDone = false;");
        return;
      }
      if (i === 352) {
        out.push("        if (_isErrorResponse || (_yarStreamIsFirst && !_yarEverStreamed) || !_desktopSawStream) {");
        return;
      }
      out.push(l);
    });
    expect(out.join("\n")).toBe(pz.join("\n"));
    // C461 module replay: pm-enrichment-dispatch.js body. 2026-11-07 re-pin:
    // the module legitimately evolved post-extraction — a6a317c78 desktop-primary
    // retry (Boss 2026-11-06 report), ca4e338ee orphan-desktop dedup, 53d78e37b
    // relevance gate (#1201) — so "module == e6032cfa 39L zone" equality was only
    // true at extraction time; that lineage check lives in the host replay above.
    // Module side now pins token-wise to its latest lineage commit: any future
    // module edit must re-pin with attribution (house pattern) or this trips.
    const ENR_F = path.join(REPO, "src/chatroom/pm-enrichment-dispatch.js");
    // [C970 re-pin 2026-11-12] #1698 W1110 sweep (55dbee965) replaced the silent
    // catch(_) with a bounded dispatch-aborted trail — sanctioned module
    // amendment; lineage pin advanced to the sweep commit (house pattern).
    const enrAt = execSync("git show 55dbee965:src/chatroom/pm-enrichment-dispatch.js", {
      cwd: REPO,
      maxBuffer: 1 << 24,
    })
      .toString()
      .split("\n");
    const enrNow = fs.readFileSync(ENR_F, "utf8").split("\n");
    const tok = (lines) =>
      lines
        .map((l) => l.trim())
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ");
    expect(tok(enrNow)).toBe(tok(enrAt));
  });

  test("G2: the 5 live-binding transforms pinned exactly (getters + reset routing)", () => {
    const z = zoneLineage.split("\n"); // KEY-TRUTH purged + fills reverted: offsets at pin numbering
    expect(z[3722 - 3690].trim()).toContain("fbResult?.content && ctx._yarEverStreamed");
    expect(z[3727 - 3690].trim()).toBe("if (_fbTrimMarker && ctx._yarStreamDone) {");
    expect(z[3738 - 3690].trim()).toBe("if (ctx._yarStreamDone) {");
    expect(z[3751 - 3690 + 9].trim()).toBe("ctx._resetYarStreamDone();"); // C157b: +9 line shift
    expect(z[4033 - 3690 + 9].trim()).toBe(
      "if (_isErrorResponse || (ctx._yarStreamIsFirst && !ctx._yarEverStreamed) || !_desktopSawStream) {",
    ); // C157b: +9
    // C157b: fullText now carried in fallback stream-done payload (rescue-render contract)
    expect(z[62].trim()).toBe("fullText: fbResult?.content || null,");
    // old raw mutable forms gone from the zone
    expect(liveZone).not.toContain("if (_yarStreamDone) {");
    expect(liveZone).not.toContain("_yarStreamDone = false;");
    // entry-frozen consts stay verbatim reads
    expect(zone).toContain("streamId: _yarStreamId,");
    expect(zone).toContain("responseId: _yarResponseId,");
    expect(zone).toContain("contextUtilization: _yarContextPct || 0,");
    expect(zone).toContain('compressionTier: _yarContextTier || "full",');
  });

  test("G3: host delegate contract (23 lines: banner + 19-prop ctx + close + void await)", () => {
    expect(delStart).toBeGreaterThan(0);
    expect(delRegion.length).toBe(48); // [P2] +8 getter splits; [P3 e302 2026-11-29] +14L gate (pin-accuracy) → 48
    expect(createHash("sha256").update(delRegion.join("\n"), "utf8").digest("hex")).toBe(
      "7e750b12b0e2897c5d957684840d366a79354424599b71f2238bebea48b76de2",
    ); // [P3 e302 2026-11-29] re-pin: 1c43614b…3d77 (31L void-await window) → 48L delivered-gate window — sanctioned contract change (P5 return now gated at relay.js:524, bug :302). Prior 2026-11-13: byte pin (932B, C502) → sha256 content pin
    expect(delRegion[1].trim()).toBe("const _fbCtx = {");
    expect(delRegion[29].trim()).toBe("};"); // [P2] +8 shift
    expect(delRegion[30].trim()).toBe(
      "const _fbResult = await this._pmFallbackFlow(channelName, messageData, _fbCtx);",
    ); // [P3 e302 2026-11-29] capture replaces void await
    expect(delRegion[44].trim()).toBe("}"); // [P3 e302 pin-accuracy] gate block close (46->44: gate block is 14L actual)
    expect(delRegion[45].trim().startsWith("// --- DISPATCH PIPELINE")).toBe(true); // [P3 e302 pin-accuracy] region end unchanged
    for (const n of [
      "runtimeResult,",
      "_hasAttachments,",
      "_yarConfig,",
      "_semanticContextHint,",
      "_cleanedUserText,",
      "_requestHistoryRef,",
      "_requestTopicContext,",
      "_requestTopicId,",
      "_yarT0,",
      "_yarStreamId,",
      "_yarResponseId,",
      "_yarOnStream,",
      "_yarOnStep,",
      "_yarContextPct,",
      "_yarContextTier,",
    ]) {
      expect(
        delRegion.some((l) => l.trim() === n),
        `ctx prop ${n}`,
      ).toBe(true);
    }
    expect(
      delRegion.some(
        (l, i) =>
          l.trim() === "get _yarEverStreamed() {" &&
          delRegion[i + 1].trim() === "return _pmStream._yarEverStreamed;" &&
          delRegion[i + 2].trim() === "},",
      ), // C502 stream factory
      "getter 1 (3-line, P2 formatter split)",
    ).toBe(true);
    expect(
      delRegion.some(
        (l, i) =>
          l.trim() === "get _yarStreamDone() {" &&
          delRegion[i + 1].trim() === "return _pmStream._yarStreamDone;" &&
          delRegion[i + 2].trim() === "},",
      ), // C502 stream factory
      "getter 2 (3-line, P2 formatter split)",
    ).toBe(true);
    expect(
      delRegion.some(
        (l, i) =>
          l.trim() === "get _yarStreamIsFirst() {" &&
          delRegion[i + 1].trim() === "return _pmStream._yarStreamIsFirst;" &&
          delRegion[i + 2].trim() === "},",
      ), // C502 stream factory
      "getter 3 (3-line, P2 formatter split)",
    ).toBe(true);
    expect(
      delRegion.some(
        (l, i) =>
          l.trim() === "_resetYarStreamDone() {" &&
          delRegion[i + 1].trim() === "_pmStream._resetYarStreamDone();" &&
          delRegion[i + 2].trim() === "},",
      ), // C502 stream factory
      "reset (3-line, P2 formatter split)",
    ).toBe(true);
    // [P3 e302 2026-11-29] contract FLIPPED: delegate now forwards its result and the
    // host gates on provider==="runtime" (delivered reply stops the ladder before
    // P6-P9 — bug :302). Approval/warning lanes still fall through, so the family
    // contrast vs C57/C60 unchanged-tunnelling remains via _pmRunZone/_pmAiPipeline.
    expect(relay).toMatch(/const _fbResult = await this\._pmFallbackFlow/);
    expect(relay).toMatch(/_fbResult\.provider === "runtime"/);
    // zone gone from host (anchor + zone-unique tokens migrated)
    expect(relay).not.toContain("try YAR ONLY if runtimeResult");
    expect(relay).not.toContain("GLOBAL_PLACEHOLDER_RE");
    expect(relay).not.toContain("Attempting YAR direct call");
  });

  test("G4: wiring — require + apply after pm-pipeline sibling (family order)", () => {
    expect(
      (relayWiring.match(/const \{ applyPmFallbackMethods \} = require\("\.\/relay-pm-fallback"\);/g) || []).length,
    ).toBe(1);
    expect((relayWiring.match(/applyPmFallbackMethods\(ChatroomRelay\.prototype\);/g) || []).length).toBe(1);
    const reqPipe = relayWiring.indexOf('require("./relay-pm-pipeline")');
    const reqNew = relayWiring.indexOf('require("./relay-pm-fallback")');
    const appPipe = relayWiring.indexOf("applyPmPipelineMethods(ChatroomRelay.prototype);");
    const appNew = relayWiring.indexOf("applyPmFallbackMethods(ChatroomRelay.prototype);");
    expect(reqNew).toBeGreaterThan(reqPipe); // family order: intercept -> routing -> pipeline -> fallback
    expect(appNew).toBeGreaterThan(appPipe);
    expect((part.match(/proto\._pmFallbackFlow = async function/g) || []).length).toBe(1);
    // [BATCH4] entry orchestrates the 10 step modules (one require each)
    for (const f of stepFiles) {
      expect(part, `step require ${f}`).toContain(`require("./relay-pm-fallback-steps/${f.replace(/\.js$/, "")}")`);
    }
    // _hasAttachments stays in the ENTRY prologue: its sole consumer is the
    // entry-level YAR guard (`!_hasAttachments`), which is a G1-pinned zone
    // skeleton line — moving the destructure into a step would orphan it
    // (unused-var) while the guard still needs the local. Part-level check,
    // same treatment as the `let runtimeResult` rebind below.
    expect(part).toContain("const _hasAttachments = ctx._hasAttachments;");
    for (const n of [
      "_yarConfig",
      "_semanticContextHint",
      "_cleanedUserText",
      "_requestHistoryRef",
      "_requestTopicContext",
      "_requestTopicId",
      "_yarT0",
      "_yarStreamId",
      "_yarResponseId",
      "_yarOnStream",
      "_yarOnStep",
      "_yarContextPct",
      "_yarContextTier",
    ]) {
      expect(liveZone, `part inbound ctx destructure ${n}`).toContain(`const ${n} = ctx.${n};`); // [BATCH4] destructures moved into step prologues
    }
    expect(part).toContain("let runtimeResult = ctx.runtimeResult;"); // LET — zone rebinds (AST finding)
  });

  test("G5: geometry pins exact (relay 215,141B / 4,290L; part 31,035B / 607L)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    expect(fs.statSync(PART_F).size).toBe(6231); // [2026-11-17 BATCH4 split: 30317 -> 6231 entry-only; cores moved to relay-pm-fallback-steps/ (G5-B pins per-file) // [2026-11-17 dead-require cut: 30364 -> 30317 (-47B = 18sp + 28ch + \n), measured not estimated; the queue row predicted -45B/30319 and was WRONG. Line was a byte-verbatim pin inheritance (e6032cfa relay.js:4158) -> replayed via DEAD_REQUIRE_CUT so G1 still proves lineage] // [2026-11-17 re-pin: #3478 bf882ebc0 chatroomFs boundary +55B = +45B require line (host-level, outside zone) + 2×(+5B) _p3fs.→chatroomFs. — lineage re-based via FS_BOUNDARY_REPLAY, NOT hand-tweaked] // [2026-11-13 re-pin: #1963 c380fb348 +4L/+248B empty-catch fills landed unpinned; debt beat +1L/+145B badge catch fill — G1 lineage re-based via SANCTIONED_FILLS] // C767 re-pin 2026-11-08: 8af16f8dd KEY-TRUTH block (+280B fallback path) // C461: 31035 - 1399 (39L enrichment block -> pm-enrichment-dispatch.js, 9L seam)
    expect(pLines.length - 1).toBe(125); // [2026-11-17 BATCH4 split: 588 -> 125 orchestrator]
    // [BATCH4 G5-B] step-module geometry (measured at split; any edit re-pins here)
    const STEP_GEOM = {
      "channel-fanout.js": [3205, 65],
      "desktop-broadcast.js": [3865, 76],
      // [2026-11-30 :302+G] 3659/77 -> 5175/100: header pin note (+6L) + mid-turn
      // delete guard inside the core (+17L core, GUARD_SWAP-replayed, G5-B re-pin).
      "history-commit.js": [5175, 100],
      // [2026-12-12 pm-truth re-pin] 1194/25 -> 1751/34: epilogue OUTSIDE
      // the BATCH4 pin range rewrites the canned "temporary API issue" sentence with
      // the real cause when the fallback actually ran and produced nothing (12-12:
      // two stalled attempts, 34 min). Core bytes untouched -> G1/G2 still byte-exact;
      // behaviour pinned by pm-attempt-truth.test.js.
      // [2026-12-13 no-AI-honesty re-pin] 1751/34 -> 3457/63: a SECOND epilogue branch
      // (still outside the pin range) stops calling a configured install "No AI
      // configured". Measured 12-12: 6 non-empty apiKeys (zai-coding x4, deepseek,
      // openai) yet the "+ read-jpg" reply said "Add an API key in Settings". The
      // guided sentence now survives only when nothing is configured; behaviour
      // pinned by pm-no-ai-configured-honesty.test.js. Core bytes untouched.
      "no-ai-message.js": [3457, 63],
      "phone-media-rewrite.js": [3272, 62],
      "placeholder-guard.js": [2011, 35],
      "response-polish.js": [4123, 83],
      "rich-card-fallback.js": [3442, 65],
      "topic-badge.js": [1834, 36],
      // [2026-11-21 #4284] 6251/121 -> 6368/122: Boundary-owner require (+57B/1L)
      // + fullText call site routed through toStreamDoneText (+60B, same line).
      // Lineage replay re-based via BOUNDARY_SWAP above; behaviour pinned by w1130.
      // [2026-12-12 pm-truth re-pin] 6368/122 -> 6758/127: epilogue OUTSIDE
      // the pin range records _pmFallbackMissed when the fallback ran and produced
      // nothing (advisory flag, zero behaviour change). Core bytes untouched.
      "yar-fallback-run.js": [6758, 127],
    };
    for (const [f, [b, l]] of Object.entries(STEP_GEOM)) {
      const fp = path.join(STEPS_DIR, f);
      expect(fs.statSync(fp).size, `${f} bytes`).toBe(b);
      expect(fs.readFileSync(fp, "utf8").split("\n").length - 1, `${f} lines`).toBe(l);
    } // [2026-11-17 dead-require cut: 589 -> 588] // [2026-11-17 re-pin: 588 -> 589 = the #3478 chatroomFs require line] // [2026-11-13 re-pin: 587 + 1 badge fill] // #1963: 583 -> 587 (2 two-line fills) // C767 re-pin: 579 -> 583 (KEY-TRUTH block) // C461: 607 - 39 + 9 + 2 (require wiring block)
  });

  test("G6: 5-locals census preserved part-side (r61 P5 zone census 4/7/2/2/2 + wrapper refs)", () => {
    const wc = (n) => zone.split("\n").filter((l) => new RegExp("\\b" + n + "\\b").test(l)).length; // [BATCH4] census on the reassembled logical zone (entry + cores, pin order)
    // zone census 4/7/2/2/2 + 1 ctx destructure each + 1 header prose each
    expect(wc("_requestHistoryRef")).toBe(4); // [BATCH4] zone census 4/8/2/2/2 (was part-side 6/10/4/4/4 incl. header prose)
    expect(wc("_requestTopicId")).toBe(8); // [2026-11-13 re-pin: +1 #1963 topic:status fill line] // part-side census (relay-pm-fallback.js) — host-side moved in C502, part keeps 9
    expect(wc("_cleanedUserText")).toBe(2);
    expect(wc("_requestTopicContext")).toBe(2);
    expect(wc("_semanticContextHint")).toBe(2);
  });

  test("G7: both files parse clean + part export shape + second-consumer import", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-pm-fallback.js", { cwd: REPO, stdio: "pipe" });
    expect(part).toContain("module.exports = { applyPmFallbackMethods };");
    // second-consumer import (NOT a migration): _extractRichCard required in both files
    expect(fs.readFileSync(path.join(STEPS_DIR, "rich-card-fallback.js"), "utf8")).toContain(
      'require("../relay-utils")',
    ); // [BATCH4] second consumer moved with its only zone use (path rebased)
    for (const f of stepFiles)
      execSync(`node --check src/chatroom/relay-pm-fallback-steps/${f}`, { cwd: REPO, stdio: "pipe" });
    // AME C86 re-base: host consumer call migrated into relay-yar-delivery-wiring.js
    const yarPartSrc = fs.readFileSync(path.join(REPO, "src/chatroom/relay-yar-delivery-wiring.js"), "utf8");
    expect(yarPartSrc).toContain("_extractRichCard(ext, buf, filePath)");
  });

  test("G8: mojibake vigilance — 4 PRE-EXISTING â sequences preserved, zero NEW", () => {
    expect(part.split("â").length - 1).toBe(4); // inherited @ e6032cfa, byte-verbatim
    const wrapper = part.split(pLines.slice(aIdx, footIdx).join("\n")).join(""); // [BATCH4] wrapper = module head + requires (entry minus skeleton region)
    expect(wrapper.includes("â")).toBe(false); // wrapper pure ASCII
    expect(relay).not.toContain("Attempting YAR direct call"); // sanity: content migrated
  });

  test("G9: zero silent catches — every catch in the part leaves a bounded trail (2026-11-13 debt)", () => {
    // debt-scan silent_catch regex + comment-only catch bodies both count.
    const src = liveZone; // [BATCH4] whole logical part: entry + step modules
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/); // {} — truly empty
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\/\/[^\n]*\s*\}/); // comment-only (regex-lint blind spot)
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\/\*[^*]*\*\/\s*\}/); // block-comment-only (badge form, fixed today)
    // the 3 sanctioned fills are present and bounded (debug/warn level, no throw, no retry)
    expect(src).toContain('logger.debug("[Relay] topic badge build failed (best-effort):", _?.message || _);');
    expect(src).toContain('logger.warn("[Relay] topic_switch transparency emit failed:", _e?.message || _e);');
    expect(src).toContain(
      'logger.warn("[Relay] topic:status/updated broadcast failed (orig topic " + _requestTopicId + "):", _e?.message || _e);',
    );
  });
});
