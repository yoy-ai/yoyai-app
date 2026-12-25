/**
 * r65: relay-pm-run.js Z2 run zone migration (C63) — guards
 *
 * Zone relay.js L3220-3685 @ pin 701ebe59 (466 lines): the
 * if (_hasAttachments && this.yar) block — attachment-path YAR run + main
 * YAR run + provider cascade + streaming flush gates + trim-marker notices +
 * stall recovery + error ladder to runtimeResult. Largest single knife of
 * the _processMessage split (spec step 3 fourth knife).
 *
 * 455 of 466 lines byte-verbatim; 11 code lines carry the documented
 * closure-mutable-flag transforms (3 P3 flags read via ctx getters + 2
 * post-flush resets via ctx._resetYarStreamDone). runtimeResult +
 * _yarContextPct rebind part-side (LET) and flow back via ctx.out bundle.
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const {
  assertRelayHostGeometry,
  assertPmRunGeometry,
  assertPartGeometry,
  RELAY_PM_ROUTING,
  RELAY_PM_PIPELINE,
} = require("./helpers/relay-host-geometry.js");
const { snapshotOf, expectPinSnapshot } = require("./helpers/pin-snapshot.js"); // single owner (sha256 content pins)

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-pm-run.js");
const relay = fs.readFileSync(RELAY_F, "utf8");
// [2026-11-07 retarget] C634 moved the mixin wiring block to relay-apply-mixins.js —
// wiring asserts (G7) read the concat; geometry asserts keep relay.js-only.
const relayWiring = relay + fs.readFileSync(path.join(path.dirname(RELAY_F), "relay-apply-mixins.js"), "utf8");
const part = fs.readFileSync(PART_F, "utf8");
const rLines = relay.split("\n");
const pLines = part.split("\n");
const PIN = "701ebe59";
const Z0 = 3220,
  Z1 = 3685;

// [COMPLEXITY BATCH 4 2026-11-17] family-scope concat (tier2/d15 precedent):
// G1/G2/G6 read part + relay-pm-zone-steps/* so the batch-4 commits (execute/
// resolve-route/cascade) keep ONE census owner instead of churning pins per commit.
const ZONE_STEPS_DIR = path.join(REPO, "src/chatroom/relay-pm-zone-steps");
const zoneSteps = fs
  .readdirSync(ZONE_STEPS_DIR)
  .filter((f) => f.endsWith(".js"))
  .sort()
  .map((f) => fs.readFileSync(path.join(ZONE_STEPS_DIR, f), "utf8"))
  .join("");
const pLinesFam = (part + zoneSteps).split("\n");
const zoneStart = part.indexOf("    if (_hasAttachments && this.yar) {"); // C766 2026-11-08: ba0783159 dedented the zone 6→4 spaces
const zoneEnd = part.indexOf("    ctx.out = { runtimeResult, _yarContextPct };");
const zoneInPart = part.substring(zoneStart, zoneEnd) + zoneSteps; // batch4: + zone-steps family scope
const wc = (arr, n) => arr.filter((l) => new RegExp("\\b" + n + "\\b").test(l)).length;

describe("r65: relay-pm-run.js Z2 run zone migration (C63)", () => {
  test("G1: zone lineage — last-touch sha256 zone pin (byte-pin→sha256 conversion 2026-11-15)", () => {
    // Lineage history: zone carved byte-verbatim from relay.js@701ebe59 (C63),
    // re-anchored to part@8af16f8dd (C766 cascade wave 2026-11-08), re-anchored
    // again to part@f8474dec2 (#2902 bounded friendlyError trail L408,
    // 2026-11-14 — that PR did NOT re-pin in-PR, leaving G1 red on main).
    // Git-show byte pins CANNOT be re-anchored within the same PR as a squash
    // merge (the anchor SHA only exists pre-merge), so every sanctioned zone
    // edit was structurally BLOCKED — the last production empty-catch sink
    // (relay-pm-run.js:332 .catch(() => {})) sat queue-BLOCKED 10+ beats.
    // Converted to snapshotOf sha256 zone pin (Charles 11:05 directive
    // 2026-11-13; precedent: G1b digest #2503/#2538) — sanctioned edits re-pin
    // via YOY_PIN_UPDATE=1 in the SAME PR; structural transforms stay guarded
    // by G2 (counts), G3/G6/G7/G8 (wiring), G1b (health-report module);
    // byte-replay drift stays owned by r56 (reconstructs from live bytes).
    // 2026-11-21 re-pin (Δ +344B/+6L): #4284 moved fullText normalisation to the
    // producer boundary — relay-pm-zone-steps/shared.js gained one stream-done-text
    // require + the funnel guard in flushStreamDone. Reviewed: the Δ is exactly that
    // block (8035 -> 8379B shared.js); no other zone-steps file moved. The boundary
    // contract is pinned by w1130-stream-done-text-boundary.test.js.
    expectPinSnapshot("r65-pm-run-zone", snapshotOf(zoneInPart));
    // old inline zone is GONE from host (migrated, not duplicated)
    expect(relay).not.toContain("if (_hasAttachments && this.yar) {");
    expect(relay).toContain("--- RUN ZONE (P4");
  });

  test("G1b: knife-6 module replay \u2014 pm-run-health-report.js body sha256 digest pin (byte-replay retired)", () => {
    const mod = fs.readFileSync(path.join(REPO, "src/chatroom/pm-run-health-report.js"), "utf8");
    const fnA = mod.indexOf("function reportRunHealth({");
    expect(fnA).toBeGreaterThan(0);
    const bodyStart = mod.indexOf("\n", fnA) + 1;
    const bodyEnd = mod.lastIndexOf("}\n\nmodule.exports");
    const body = mod.substring(bodyStart, bodyEnd).replace(/\n+$/, ""); // function body, dedented 12->0, trailing blank stripped
    // [debt beat 2026-11-14] byte-replay retired -> sha256 digest (precedent #2503/#2538; re-pinned queue row 4).
    expect(snapshotOf(body).sha256).toBe(
      // 2026-11-19 fay-lane re-pin: reportRunHealth body now delegates to single-owner helpers (_defaultChatRole/_defaultCostUnit equivalents inside this module) and biome normalised formatting. The three structural pins below still hold, and w1110-a63-pm-run-health-probe-trail-pins passes — the digest moved, the behaviour did not.
      "1f3062282112b32ef16f55b309977c6376e85e78eb8d8d612ad1ec52a60c845e", // C462 knife-6 body + #1698 C970 trail; re-pinned queue row 4 (probe owner → helpers, prose reword + same-PR re-pin)
    );
    // unconditional structural pins (survive digest re-pins)
    // 2026-11-19 fay-lane: the two lanes now live in single-owner helpers (_reportStreamDeath / _reportCascadeFailover)
    // inside this same module, so the guarantee is checked where the calls actually are. The intent is unchanged: both
    // lanes must still report a failure.
    expect(mod).toContain("relay.healthMonitor.reportFailure(_deadRouteKey, _se);"); // stream-death lane (helper-owned)
    expect(mod).toContain("relay.healthMonitor.reportFailure(_activeRouteKey, _cascErr);"); // cascade lane (helper-owned)
    expect(mod).toContain("function _reportStreamDeath(");
    expect(mod).toContain("function _reportCascadeFailover(");
    expect(mod).toContain("relay._notifyDesktop("); // failover badge + all-failed lanes (helper-owned since 2026-11-19)
    expect(fs.readFileSync(path.join(REPO, "src/chatroom/relay-config-helpers.js"), "utf8")).toContain(
      "[SmartRouter] primary-provider probe failed",
    ); // W1110 A63-1 bounded trail (owner migrated to helpers, queue row 4)
    expect(mod).not.toContain("process.exit"); // retired debt transforms stay retired (checked module-wide, stricter)
  });
  test("G2: 11 transform pins exact (3-flag family; comments preserved verbatim)", () => {
    // [BATCH4 c2 2026-11-17 re-measure, same-PR] the two per-lane copies of the
    // trim-marker ternary unified into shared.findTrimMarker: 2 -> 1
    expect((zoneInPart.match(/&& ctx\._yarEverStreamed/g) || []).length).toBe(1);
    expect((zoneInPart.match(/if \(_attTrimMarker && ctx\._yarStreamDone\) \{/g) || []).length).toBe(1);
    expect((zoneInPart.match(/if \(_trimMarker && ctx\._yarStreamDone\) \{/g) || []).length).toBe(1);
    // [BATCH4 c2 2026-11-17 re-measure, same-PR] the three per-lane
    // `if (ctx._yarStreamDone) {` flush gates + both lane-side resets moved
    // into shared.flushStreamDone (single owner): 3 -> 1 gate, 2 -> 1 reset.
    // The attachment happy lane keeps its original no-reset shape via
    // opts.reset === false inside the owner.
    expect((zoneInPart.match(/if \(ctx\._yarStreamDone\) \{/g) || []).length).toBe(1);
    expect((zoneInPart.match(/ctx\._resetYarStreamDone\(\);/g) || []).length).toBe(1);
    expect(zoneInPart).toContain(
      "if (ctx._yarEverStreamed && ctx._yarStreamSent && ctx._yarStreamSent.trim().length > 50) {",
    );
    expect(zoneInPart).toContain("response: ctx._yarStreamSent.trim() + _stallNote,");
    // L3660-3661 comments mention the trackers by name — byte-verbatim (family doctrine)
    expect(zoneInPart).toContain("prevent. Now uses the real in-scope trackers: `_yarEverStreamed` (set by the");
    expect(zoneInPart).toContain("shared stream handler) and `_yarStreamSent` (text actually forwarded).");
    // zero bare flag refs on code lines inside part
    const code = zoneInPart
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    for (const n of ["_yarEverStreamed", "_yarStreamDone", "_yarStreamSent"]) {
      expect(code.includes("ctx." + n)).toBe(true);
      expect(code.replace(new RegExp("ctx\\." + n, "g"), "")).not.toMatch(new RegExp("(^|[^.\\w])" + n + "\\b"));
    }
  });

  test("G3: host delegate contract (36-line region: [P2] formatter split getters; banner + 21-prop ctx + await + forward + 2 write-backs)", () => {
    const dIdx = rLines.findIndex((l) => l.includes("RUN ZONE (P4"));
    expect(dIdx).toBeGreaterThan(0);
    const del = rLines.slice(dIdx, dIdx + 36); // [P2] +8 getter splits
    expect(del.length).toBe(36); // [P2] 28→36
    expect(Buffer.byteLength(del.join("\n"), "utf8")).toBe(1146); // C502: +39B wiring head (1146; P2: 1107)
    expect(del[0].trim().startsWith("// --- RUN ZONE (P4")).toBe(true);
    expect(del[1].trim()).toBe("const _runCtx = {");
    expect(del[31].trim()).toBe("};"); // [P2] +8 shift
    expect(del[32].trim()).toBe("const _runResult = await this._pmRunZone(channelName, messageData, _runCtx);"); // [P2] +8
    expect(del[33].trim()).toBe("if (_runResult !== undefined) return _runResult;"); // [P2] +8
    expect(del[34].trim()).toBe("runtimeResult = _runCtx.out.runtimeResult;"); // [P2] +8
    expect(del[35].trim()).toBe("_yarContextPct = _runCtx.out._yarContextPct;"); // [P2] +8
    // 15 entry-copy props + runtimeResult + _yarContextPct + 3 getters + reset = 21
    for (const n of [
      "_activeRouteKey,",
      "_cleanedUserText,",
      "_hasAttachments,",
      "_requestHistoryRef,",
      "_requestTopicContext,",
      "_requestTopicId,",
      "_semanticContextHint,",
      "_yarConfig,",
      "_yarContextTier,",
      "_yarOnStream,",
      "_yarOnStep,",
      "_yarResponseId,",
      "_yarStreamId,",
      "_yarT0,",
      "_deriveFailureStatus,",
      "runtimeResult,",
      "_yarContextPct,",
    ]) {
      expect(
        del.some((l) => l.trim() === n),
        `ctx prop ${n}`,
      ).toBe(true);
    }
    expect(
      del.some(
        (l, i) =>
          l.trim() === "get _yarEverStreamed() {" &&
          del[i + 1].trim() === "return _pmStream._yarEverStreamed;" && // C502
          del[i + 2].trim() === "},",
      ),
    ).toBe(true); // [P2] 3-line
    expect(
      del.some(
        (l, i) =>
          l.trim() === "get _yarStreamDone() {" &&
          del[i + 1].trim() === "return _pmStream._yarStreamDone;" && // C502
          del[i + 2].trim() === "},",
      ),
    ).toBe(true); // [P2] 3-line
    expect(
      del.some(
        (l, i) =>
          l.trim() === "get _yarStreamSent() {" &&
          del[i + 1].trim() === "return _pmStream._yarStreamSent;" && // C502
          del[i + 2].trim() === "},",
      ),
    ).toBe(true); // run-delegate only (fbCtx has _yarStreamIsFirst instead) [P2] 3-line
    expect(
      del.some(
        (l, i) =>
          l.trim() === "_resetYarStreamDone() {" &&
          del[i + 1].trim() === "_pmStream._resetYarStreamDone();" && // C502
          del[i + 2].trim() === "},",
      ),
    ).toBe(true); // [P2] formatter split 3-line
  });

  test("G4: geometry pins exact (relay 37,312B / 730L; part 24,250B / 467L)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    assertPmRunGeometry(PART_F, pLines); // single owner: helpers/relay-host-geometry.js RELAY_PM_RUN — do NOT re-pin per-suite
  });

  test("G5: family geometry chain (parts carry forward; relay keeps shrinking)", () => {
    expect(fs.statSync(path.join(REPO, "src/chatroom/relay-pm-intercept.js")).size).toBe(4637); // C57
    assertPartGeometry("relay-pm-routing.js", path.join(REPO, "src/chatroom/relay-pm-routing.js"), RELAY_PM_ROUTING); // single owner: helpers/relay-host-geometry.js
    // [P1-8 2026-10-26] Biome reflow + later waves: 36,158B -> 34,988B
    // [P3-84 2026-10-29] turn-resume wrapper -> 36,177B
    assertPartGeometry("relay-pm-pipeline.js", path.join(REPO, "src/chatroom/relay-pm-pipeline.js"), RELAY_PM_PIPELINE); // single owner: helpers/relay-host-geometry.js
    // relay-pm-fallback.js size: owned by r63 G5 PART_F (r63-pm-fallback-tail-cut.test.js:368) — was re-pinned here too = 2 owners of 1 number (30364); the old "single pin (no other owner)" note here was measurably false
    expect(fs.statSync(path.join(REPO, "src/chatroom/relay-pm-dispatch.js")).size).toBe(22711); // [2026-12-24] 22,283 -> 22,711 (+428B): Gap A — _pmOrderRoutingKeys now threads taskText into SmartRouter.resolve() so content-aware tier ranking runs on PM/background dispatch too. Declared in the same commit as the part edit; r64 G1 sha256 zone pin re-pinned via YOY_PIN_UPDATE=1. // [2026-11-23 00:38 Charles] 21,715 -> 22,283 (+568B): b733a6027/e6698631a (blank assistant bubble) added the empty-message guard in the dispatch path. Declared; both suites carry the same number, so both move together. // [2026-11-18 re-pin: CC64->0 debt beat, 6 single-owner helpers + biome useConst fix; 21947 was a mid-refactor figure; sha256 pin r64 G1 owns drift] // [2026-11-13 re-pin: zai-coding FIX scar 6L→1L owner (-214B)] // C462 knife-7: 21605 - 1218 (30L routing-actions -> pm-dispatch-routing-actions.js + 3L seam)
    // relay-pm-run.js size: owned by G4 via RELAY_PM_RUN above (was re-pinned here too = 2 owners of 1 number)
  });

  test("G6: census — host Z2 window + part-side mirrors (r61 P4 row lives part-side)", () => {
    const defIdx = rLines.findIndex((l) => /^ {2}async _processMessage\(channelName, messageData\) \{/.test(l));
    const nextIdx = rLines.findIndex((l) => /^ {2}_buildUnifiedSystemPrompt\(/.test(l));
    const bodyLines = rLines.slice(defIdx, nextIdx);
    const gateIdx = bodyLines.findIndex((l) => l.includes("const _gateCtx = { msgText, _semanticContextHint };"));
    const catchRelIdx = bodyLines.findIndex((l, i) => i > gateIdx && /^ {4}\} catch \(e\) \{/.test(l));
    const z2 = bodyLines.slice(gateIdx, catchRelIdx);
    // host Z2 window after C63 P4 cut: hist 5 (4 + 1 delegate), topicId 8, cleand 3, topicCtx 3, hint 4
    expect(wc(z2, "_requestHistoryRef")).toBe(5);
    expect(wc(z2, "_requestTopicId")).toBe(5); // C502: 4 refs moved to relay-pm-stream.js
    expect(wc(z2, "_cleanedUserText")).toBe(4); // 3 -> 4 [Hugo 2026-12-11 PR #5079 stack, A4 read-verify-m4a]: +1 real rebind after the attachment pre-processor
    expect(wc(z2, "_requestTopicContext")).toBe(3);
    expect(wc(z2, "_semanticContextHint")).toBe(4);
    // part-side census, family scope part+zone-steps (batch4 2026-11-17 re-measure:
    // execute.js adds one prologue destructure + seam keeps counts; header prose in
    // part unchanged, execute header mentions no census names)
    // [BATCH4 c2 2026-11-17 re-measure, same-PR] the two per-lane run()
    // destructures were replaced by shared.buildYarRequest(relay, ..., ctx, ...),
    // which reads the three names once as `ctx.<name>` — so each destructure
    // contribution (2 / 3 / 2) leaves the census; only zone + prose remain.
    // Measured live (node probe over part+zone-steps): 2 / 9 / 4.
    expect(wc(pLinesFam, "_requestHistoryRef")).toBe(2); // 2 zone (shared.js single owner reads ctx._requestHistoryRef once)
    expect(wc(pLinesFam, "_requestTopicId")).toBe(9); // 6 zone + 1 shared buildYarRequest + 2 header prose (batch4 c2 unification)
    expect(wc(pLinesFam, "_cleanedUserText")).toBe(4); // 4 zone (destructures retired into buildYarRequest params)
    expect(wc(pLinesFam, "runtimeResult")).toBe(23); // +2 step returns & seam rebind & LET seed & destructure seed & prose for the text ladder (batch4 c3 resolve-route carve, on top of the c2 census of 19)
    expect(wc(pLinesFam, "_yarStreamDone")).toBe(6); // 5 reads + 1 comment (all via ctx/reset — G2 pins forms)
    // 2 of 3 semantic-hint prompt builders migrated with the zone (host keeps 1 — r59 G4).
    // [BATCH4 c2 2026-11-17 re-measure, same-PR] the two migrated copies became
    // ONE owner in shared.sendTrimNotice and now interpolate ctx._semanticContextHint,
    // so the family literal is `${ctx._semanticContextHint}` and counts 1 (was 2).
    expect(pLinesFam.filter((l) => l.includes("[Context hint: ${ctx._semanticContextHint}]")).length).toBe(1);
    expect(pLinesFam.filter((l) => l.includes("[Context hint: ${_semanticContextHint}]")).length).toBe(0);
  });

  test("G7: wiring — require once, apply once, family order after dispatch sibling", () => {
    expect((relayWiring.match(/const \{ applyPmRunMethods \} = require\("\.\/relay-pm-run"\);/g) || []).length).toBe(1);
    expect((relayWiring.match(/applyPmRunMethods\(ChatroomRelay\.prototype\);/g) || []).length).toBe(1);
    const reqDisp = relayWiring.indexOf('require("./relay-pm-dispatch");');
    const reqRun = relayWiring.indexOf('require("./relay-pm-run");');
    const appDisp = relayWiring.indexOf("applyPmDispatchMethods(ChatroomRelay.prototype);");
    const appRun = relayWiring.indexOf("applyPmRunMethods(ChatroomRelay.prototype);");
    expect(reqRun).toBeGreaterThan(reqDisp);
    expect(appRun).toBeGreaterThan(appDisp);
    expect((part.match(/proto\._pmRunZone = async function/g) || []).length).toBe(1);
    // LET rebind seeds + out-bundle epilogue (C62 bundle shape)
    expect(part).toContain("let runtimeResult = ctx.runtimeResult;");
    expect(part).toContain("let _yarContextPct = ctx._yarContextPct;");
    expect(part).toContain("ctx.out = { runtimeResult, _yarContextPct };");
  });

  test("G8: both files parse clean + zone-unique decls migrated (not duplicated)", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-pm-run.js", { cwd: REPO, stdio: "pipe" });
    // zone-unique decls (recon4 census): live ONLY in the part
    // C462 knife-6: _cascStatus + _deadRouteKey now live in pm-run-health-report.js
    // [batch4 c2] zone-unique decls may live in any family member (part or
    // relay-pm-zone-steps/*) — family-concat scope, tier2/d15 precedent.
    for (const tok of ["_stallNote", "_MEDIA_TOOLS", "_trimMarker"]) {
      expect(relay.includes(tok), `host must not contain ${tok}`).toBe(false);
      expect(
        pLinesFam.some((l) => l.includes(tok)),
        `family must contain ${tok}`,
      ).toBe(true);
    }
    const healthMod = fs.readFileSync(path.join(REPO, "src/chatroom/pm-run-health-report.js"), "utf8");
    for (const tok of ["_cascStatus", "_deadRouteKey"]) {
      expect(relay.includes(tok), `host must not contain ${tok}`).toBe(false);
      expect(healthMod.includes(tok), `health module must contain ${tok}`).toBe(true);
    }
    execSync("node --check src/chatroom/pm-run-health-report.js", { cwd: REPO, stdio: "pipe" });
    expect(part).toContain("module.exports = { applyPmRunMethods };");
    // module deps live family-side ([batch4 c3] the text-path carve moved the
    // logger/electron/reportRunHealth requires to relay-pm-zone-steps/*,
    // re-relativised ../.. — wrapper keeps only the three zone seams)
    expect(part + zoneSteps).toContain('require("../../runtime/logger")');
    expect(part + zoneSteps).toContain('require("electron")');
  });
});
