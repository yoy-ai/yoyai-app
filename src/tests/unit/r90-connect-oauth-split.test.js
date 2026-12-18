/**
 * AME Cycle 90 (2026-10-20): connect-oauth-test.js extraction contract.
 *
 * The oauth+test family (5 fns: showOnboardingModal, startGoogleOAuthFlow,
 * startMicrosoftOAuthFlow, testAndSaveConnection, testCapabilityConnection —
 * zone L3781-4053 of the pre-C90 connect-tab.js, 273 lines / 12,695B, zero
 * zone-owned state) was carved MID-TAIL (between the OB_PROVIDERS close and
 * `function toggleBizCat`) into connect-oauth-test.js, a flat classic script
 * loaded right AFTER connect-tab.js and BEFORE connect-email-wizard.js.
 * Bare-name refs resolve via global lexical scope — defer order is
 * LOAD-BEARING. See r18/r19/r20 for the earlier chain segments.
 *
 * Guards (blueprint c89-connect-tab-blueprint.md — first cut must carry its
 * own r-guard, renderer side has no other safety net):
 *  G1 — script tag uniqueness + exact 5-file chain order.
 *  G2 — byte round-trip: headLeft + oauthBody + headRight reassembles the
 *       pinned pre-cut connect-tab.js exactly (sha256 + bytes + newline count).
 *  G3 — bare-identifier reconciliation: exact per-file counts for the 5 family
 *       fns AND the head-owned symbols the part consumes (zero lost, zero new).
 *  G4 — dead declarations (_scScanMap/_scConnectedCfg) stay head-owned decls
 *       exactly once and are NEVER resurrected anywhere else.
 *  G5 — family consumer sites unchanged (updateConnectSummary t1/w4, auto-
 *       export riders in connect-tail.js, wizard-side counts).
 *  G6 — both files parse (node --check).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripSweep } from "../helpers/sweep1698-reverse.js";
import { OAUTH_BODY_126 } from "./helpers/oauth-pin-126.cjs";
import { ONBOARDING_BODY_131 } from "./helpers/onboarding-pin-131.cjs";
import { wordCount } from "./helpers/word-count.js"; // [debt 115] single owner (was 5 hand copies)

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const PART = path.join(RENDERER, "js/connect-oauth-test.js");
const WIZ = path.join(RENDERER, "js/connect-email-wizard.js");
const MEM = path.join(RENDERER, "js/connect-email-memory.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const head = stripSweep(fs.readFileSync(HEAD, "utf8"));
const renderSrc = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8"));
const part = fs.readFileSync(PART, "utf8");
const wiz = stripSweep(fs.readFileSync(WIZ, "utf8"));
const mem = stripSweep(fs.readFileSync(MEM, "utf8"));
const tail = stripSweep(fs.readFileSync(TAIL, "utf8"));
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

// Part file = 8-line provenance header + verbatim zone body.
const HEADER_LINES = 8;

// --- Pinned pre-cut artifact (source of truth: git b6530953^..b6530953,
// i.e. the file as W64/838c914b left it — fixture-free pattern per r18/r19/r20)
const PRE_CUT_SHA256 = "4e44187511896f4c8b3b3c08c76ce33094a928ef1b686ebc293544775103e014"; // [2026-11-23 grace re-pin] was bdaa9905... — +820B/+15L from 7e6a666dc (#4460 first-run-wizard guard: 23+/8- in connect-oauth-test.js). Baseline only; NO amendment entry (file is spliced verbatim). // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin; // r46b re-pin (2026-11-22, row 46 step 2): renderObProviderGrid deleted from connect-render (dead v2 ob- renderer, -978B/-16L) + oauth-part call-site (-32B/-1L); virtual pre-cut delta -1010B/-17L. was 357924c0 (#4212 db6efdd32 beat 1313; was 0fbf69f4)
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// THIS lineage total: -259 B / -1 line. HEAD_BYTES was re-based to 26887 at
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// 19 sites differ). Totals re-pinned to measured reassembly.
// Re-base 2026-11-11 (ring90 Hugo): measured reassembly, three attributed deltas
// (+1951B / +25 lines total) — no pin loosened, no content reversed:
//   +1489B  connect-generic.js — generic-wizard error handling: the
//           {success:false} branch now restores conn state, renders a retry UI
//           and escapes connId (shipped inside #1698's conflict resolution).
//   +1079B  connect-oauth-test.js — console.warn trails on the three
//           best-effort catches (ticket 16 / 54572011a restore).
//   -617B   connect-details.js provider-lineup churn (c235bb184, Boss directive
//           "Gemini main, global-trust-first") — Llama card add/remove cancelled,
//           net -617B / -18 lines vs the W1109-A1 pin epoch.
// Rule kept: pins stay byte-exact (any future drift still fails loudly).
// [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
const PRE_CUT_BYTES = 178134; // [2026-11-23 grace re-pin] 177314 + 820 (7e6a666dc #4460) == 178134 == rebuilt byteLength (measured in-test).  // r46e re-pin (2026-11-22): ob- trio head -1337B, oauth calls -86B, rationale comment +144B = -1279B net. was 178089 // r46b re-pin (2026-11-22): renderObProviderGrid deleted -1010B (render -978 + oauth call-site -32). was 179099 (#4212 db6efdd32; was 179029)
const PRE_CUT_LINES = 4126; // [2026-11-23 grace re-pin] 4111 + 15 (7e6a666dc #4460 = +23/-8) == 4126 == rebuilt \n count.  // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): head -38L, oauth call-line -1L. was 4144 // r46b re-pin (2026-11-22): -17L (render -16 + oauth call-site -1). was 4161 (#4212 db6efdd32; was 4158)

// --- Pinned post-cut geometry (C91 epoch: Z-B details split carved 29,212B
// out of head on 2026-10-20 — pins rebased, see r91 guard for that lineage) ---
// C92 epoch: Z-C capability cut carved 21,187B more out of head — rebased.
const HEAD_BYTES = 26278; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): wizard-v2 ob- trio deleted from swept head -1337B/-38L. was 27111 // #4212 reformat re-pin (db6efdd32, beat 1313): head +70B/+3L catch-reflow; parts byte-identical; was 27041
const HEAD_LINES = 695; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): -38L. was 727 // #4212 reformat re-pin (db6efdd32, beat 1313): head +70B/+3L catch-reflow; parts byte-identical; was 724
const PART_BYTES = 14913; // [2026-11-23 grace re-pin] 14093 + 820 (same single commit 7e6a666dc) == 14913; delta counted ONCE.  // r46e re-pin (2026-11-22): ob- fallback calls -86B + deletion-rationale comment +144B = +47B net. was 14046 // r46b re-pin (2026-11-22): renderObProviderGrid call + header-mention removed from oauth part (-54B). was 14100 (twin-collapse; 306->285 lines)
const PART_LINES = 298; // [2026-11-23 grace re-pin] 283 + 15 (same commit) == 298.  // r46e re-pin (2026-11-22): calls -3L + comment +2L. was 284 // r46b re-pin (2026-11-22): -1L. was 285 (twin-collapse; 8 header + zone)

const TOGGLE = "function toggleBizCat(id) {";

function rebuildPreCut() {
  const oauthBody = part.split("\n").slice(HEADER_LINES).join("\n");
  // C120 re-base (C123): render/method/MCP zone (incl. MCP banner +
  // renderMacApps) moved to connect-render.js. Virtual C119-epoch head:
  // renderBody spliced back at reopenOnboarding (junction newline normalized)
  // (the C120 cut left +1 newline before the zone, -1 after; byte-neutral).
  // Proven: vh119 sha256 == d845d78ec452597eec86832cb6d0e73a84feba042a67fe86386e86d40c16f72b.
  const renderBody120 = renderSrc.split("\n").slice(10).join("\n"); // 10-line C120 header
  const r120 = head.indexOf("function reopenOnboarding() {");
  if (r120 < 0) throw new Error("reopenOnboarding anchor missing in head");
  let vh119 = head.slice(0, r120).replace(/\n$/, "") + renderBody120 + "\n" + head.slice(r120);
  // C126 re-base: splice zoneB OAuth saves back (10-line header stripped) at the
  // after-zone anchor; junction restored exactly (A + zone + B).
  const oauthBody126 = stripSweep(OAUTH_BODY_126);
  const sc126 = vh119.indexOf("async function scConnectApp(appId) {");
  if (sc126 !== vh119.lastIndexOf("async function scConnectApp(appId) {"))
    throw new Error("scConnectApp anchor missing/dup");
  vh119 = vh119.slice(0, sc126) + oauthBody126 + "\n" + vh119.slice(sc126);
  // C131 re-base: onboarding trio (L868-994, 5,416B) now lives in
  // connect-onboarding.js — splice it back (9-line header stripped) at the
  // [r46e 2026-11-22, row 46 step 4] anchor migrated: the wizard-v2 ob- trio
  // (obSetStep/obToggleKeyVisibility/selectObProvider) was deleted from the head
  // (dead ids: zero ob-step-*/ob-api-key-input/ob-provider-grid elements exist in
  // src; wizard v3 owns the modal). The C131 splice now re-inserts the onboarding
  // body at the next surviving head decl.
  // anchor, junction-normalized (-1 trailing NL + zone + 1 NL), so
  // the rebuild reaches the pinned pre-C131 head (55,097B / sha 0179b532…).
  const onbBody131 = stripSweep(ONBOARDING_BODY_131);
  const ob131 = vh119.indexOf("function refreshPersonalityPreview() {");
  if (ob131 < 0 || ob131 !== vh119.lastIndexOf("function refreshPersonalityPreview() {"))
    throw new Error("refreshPersonalityPreview anchor missing/dup (r46e migration)");
  vh119 = vh119.slice(0, ob131).replace(/\n$/, "") + onbBody131 + "\n" + vh119.slice(ob131);
  // C632 re-base: scan/security family (168L, CHARLES banner + 6 fns) now
  // lives in connect-scan.js — splice it back (9-line header stripped) at the
  // scConnectCustomApp anchor; zone self-carries its trailing NL, no junction fixup.
  const scanBody632 = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8").split("\n").slice(9).join("\n"),
  );
  const scc632 = vh119.indexOf("async function scConnectCustomApp(");
  if (scc632 < 0) throw new Error("scConnectCustomApp anchor missing");
  vh119 = vh119.slice(0, scc632) + scanBody632 + vh119.slice(scc632);
  // C134 re-base: perm-wizard family (L57-238, 8,444B line-block) now lives in
  // connect-perm-wizard.js — splice it back (9-line header stripped) before the
  // onFileAccessToggle anchor; zone self-carries its trailing NL, no junction fixup.
  const wizBody134 = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-perm-wizard.js"), "utf8").split("\n").slice(9).join("\n"),
  );
  const fat134 = vh119.indexOf("function onFileAccessToggle() {");
  if (fat134 < 0) throw new Error("onFileAccessToggle anchor missing");
  vh119 = vh119.slice(0, fat134) + wizBody134 + vh119.slice(fat134);
  // C631 re-base: provider-hint trio (2,213B incl. trailing blank line) now
  // lives in connect-hints.js — splice it back (9-line header stripped)
  // before the openConnectWizard anchor; zone self-carries its trailing NL.
  const hintsBody631 = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-hints.js"), "utf8").split("\n").slice(9).join("\n"),
  );
  const ocw631 = vh119.indexOf("function openConnectWizard(appId) {");
  if (ocw631 < 0) throw new Error("openConnectWizard anchor missing");
  vh119 = vh119.slice(0, ocw631) + hintsBody631 + vh119.slice(ocw631);

  // Cycle 91 (2026-10-20): the capability-details family (showCapabilityDetails,
  // showMilestone, OB_PROVIDERS — pre-C91 head L3141-3780) was carved from the
  // same left flank into connect-details.js. The details zone sat immediately
  // BEFORE the oauth zone (both anchored on toggleBizCat), so the rebuild gains
  // the detailsBody splice. Pins are UNCHANGED — the double-spliced rebuild
  // still hashes to PRE_CUT_SHA256 (proven at extraction time, c91-pins2.cjs).
  const detailsBody = fs
    .readFileSync(path.join(RENDERER, "js/connect-details.js"), "utf8")
    .split("\n")
    .slice(7)
    .join("\n");
  const t = vh119.indexOf(TOGGLE);
  if (t < 0) throw new Error("toggleBizCat anchor missing in head");
  // Cycle 92 (2026-10-20): the buildCapabilityGroups single function (pre-C92
  // head L548-1184, 637L/21,187B, zero closure deps) was carved into
  // connect-capability.js. Rebuild gains the capabilityBody splice, inserted
  // before cancelMilestone (the decl moved to the part, so the RIGHT anchor
  // is the post-zone head line). Pins UNCHANGED — c92-pins proof at cut time.
  const capabilityBody = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-capability.js"), "utf8").split("\n").slice(7).join("\n"),
  );
  const cIdx = vh119.indexOf("function cancelMilestone() {");
  if (cIdx < 0 || cIdx > t) throw new Error("cancelMilestone anchor missing/wrong side of toggleBizCat");
  // Cycle 101: Z-D cards zone (pre-C101 head L1078-1553) carved into
  // connect-cards.js. The zone sat between the capability splice point and
  // the toggleBizCat anchor — splice cardsBody at the MCP picker banner.
  const mIdx = vh119.indexOf("// ── MCP Connection Method Picker ──────────────────────────────");
  if (mIdx < 0 || mIdx < cIdx || mIdx > t) throw new Error("MCP banner anchor missing/misplaced (c<mp<t)");
  const cardsBody = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-cards.js"), "utf8"))
    .split("\n")
    .slice(7)
    .join("\n");
  // Cycle 108: the generic-wizard family (6 fns, pre-C108 head L1270-1586)
  // was carved into connect-generic.js. The zone sat between the MCP banner
  // and toggleBizCat — splice genericBody at the renderMacApps anchor.
  // Pins UNCHANGED — c108-rebase.cjs proof at cut time.
  const gIdx = vh119.indexOf("function renderMacApps() {");
  if (gIdx < 0 || gIdx < mIdx || gIdx > t) throw new Error("renderMacApps anchor missing/misplaced (mp<g<t)");
  const genericBody = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8").split("\n").slice(7).join("\n"),
  );
  return {
    oauthBody,
    rebuilt:
      vh119.slice(0, cIdx) +
      capabilityBody +
      vh119.slice(cIdx, mIdx) +
      cardsBody +
      vh119.slice(mIdx, gIdx) +
      genericBody +
      vh119.slice(gIdx, t) +
      detailsBody +
      oauthBody +
      vh119.slice(t),
  };
}

describe("AME Cycle 90: connect-oauth-test.js extraction (wiring + lossless)", () => {
  it("G1: exactly one tag each, chain order tab→oauth→details→wizard→memory→tail", () => {
    const chain = [
      "js/connect-tab.js",
      "js/connect-capability.js",
      "js/connect-oauth-test.js",
      "js/connect-details.js",
      "js/connect-email-wizard.js",
      "js/connect-email-memory.js",
      "js/connect-tail.js",
    ];
    const idx = chain.map((t) => html.indexOf('<script defer src="' + t + '">'));
    chain.forEach((t, i) => {
      expect(idx[i], t + " tag missing").toBeGreaterThan(-1);
      expect(html.split('<script defer src="' + t + '">').length, t + " tag not unique").toBe(2);
    });
    for (let i = 1; i < idx.length; i++) {
      expect(idx[i], chain[i] + " must load after " + chain[i - 1]).toBeGreaterThan(idx[i - 1]);
    }
  });

  it("G2: headLeft + oauthBody + headRight reassembles the pinned pre-cut file exactly", () => {
    const { rebuilt } = rebuildPreCut();
    expect(Buffer.byteLength(rebuilt, "utf8")).toBe(PRE_CUT_BYTES);
    expect(crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex")).toBe(PRE_CUT_SHA256);
    expect((rebuilt.match(/\n/g) || []).length).toBe(PRE_CUT_LINES);
    // Post-cut geometry is pinned too — an accidental re-edit of either side
    // shifts bytes before the lineage pins above can notice.
    expect(Buffer.byteLength(head, "utf8")).toBe(HEAD_BYTES);
    expect((head.match(/\n/g) || []).length).toBe(HEAD_LINES);
    expect(Buffer.byteLength(part, "utf8")).toBe(PART_BYTES);
    expect((part.match(/\n/g) || []).length).toBe(PART_LINES);
  });

  it("G3: bare-identifier reconciliation — 5 family fns + head-owned deps, exact counts", () => {
    // family fns: [name, head, part, wiz, mem, tail] — part count includes the
    // 8-line provenance header mention + the declaration (+ intra-zone refs).
    const FAM = [
      ["showOnboardingModal", 4, 2, 0, 0, 1],
      // C126 rescue: the OAuth saves zone carried one head mention of each
      // start*OAuthFlow rider - moved to connect-oauth.js (head 2->1 / 1->0).
      ["startGoogleOAuthFlow", 0, 2, 0, 0, 2],
      ["startMicrosoftOAuthFlow", 0, 2, 0, 0, 2],
      // C101 rescue: Z-D cards cut moved one head mention (escaped onclick
      // rider inside the cards zone) into connect-cards.js — head 3→2.
      // C108 rescue: the remaining two head mentions (escaped onclick riders
      // inside the generic-wizard zone) moved into connect-generic.js — 2→0.
      ["testAndSaveConnection", 0, 2, 0, 0, 1],
      ["testCapabilityConnection", 0, 2, 0, 0, 1],
    ];
    // C126 relocation: both save fns now live exactly once in connect-oauth.js.
    const saves126 = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-oauth.js"), "utf8"));
    expect(wordCount(saves126, "saveGoogleOAuthCredentials")).toBe(2); // header mention + declaration
    expect(wordCount(saves126, "saveMicrosoftOAuthCredentials")).toBe(2); // header mention + declaration
    for (const [n, h, p, w, m, t] of FAM) {
      expect(wordCount(head, n), n + " head").toBe(h);
      expect(wordCount(part, n), n + " part").toBe(p);
      expect(wordCount(wiz, n), n + " wiz").toBe(w);
      expect(wordCount(mem, n), n + " mem").toBe(m);
      expect(wordCount(tail, n), n + " tail").toBe(t);
      // The part owns each declaration exactly once, at 6-space fossil indent.
      expect(
        part.split("\n").filter((l) => new RegExp("^ {2,8}(?:async )?function " + n + "\\(").test(l)).length,
        n + " declaration count in part",
      ).toBe(1);
      // The head no longer declares any of them.
      expect(
        head.split("\n").filter((l) => new RegExp("^ {6}(?:async )?function " + n + "\\(").test(l)).length,
        n + " must not be declared in head anymore",
      ).toBe(0);
    }
    // head-owned symbols the part consumes via global lexical scope —
    // the part must reference them, the head must still own them.
    const DEPS = [
      ["connectState", 4], // twin collapse: one merged state write instead of two per-twin shapes
      ["_ctEscape", 2],
      ["showToast", 9], // twin collapse: 3 twin-only call sites folded into the owner
      ["updateConnectSummary", 3], // twin collapse: 2 twin call sites -> 1 owner call
      ["renderResolvedIntegrationRegistry", 3],
    ];
    for (const [n, p] of DEPS) {
      expect(wordCount(part, n), "part must keep consuming " + n).toBe(p);
    }
    expect(head).toContain("function updateConnectSummary() {");
    // [r46b 2026-11-22] renderObProviderGrid DELETED from connect-render.js —
    // dead wizard-v2 renderer; the part must no longer reference it at all.
    expect(renderSrc.includes("function renderObProviderGrid() {"), "v2 grid renderer must stay deleted").toBe(false);
    expect(part.includes("renderObProviderGrid"), "oauth part must not consume deleted renderer").toBe(false);
  });

  it("G4: dead declarations stay head-owned, never resurrected", () => {
    for (const n of ["_scScanMap", "_scConnectedCfg"]) {
      expect(wordCount(head, n), n + " lives exactly once in head (the decl)").toBe(1);
      expect(wordCount(part, n), n + " must not appear in part").toBe(0);
      expect(wordCount(wiz, n), n + " must not appear in wiz").toBe(0);
      expect(wordCount(mem, n), n + " must not appear in mem").toBe(0);
      expect(wordCount(tail, n), n + " must not appear in tail").toBe(0);
    }
    expect(head).toContain("const _scScanMap = {};");
    expect(head).toContain("const _scConnectedCfg = {};");
  });

  it("G5: family consumer sites unchanged (auto-export riders + t1/w4)", () => {
    expect(tail).toContain("window.showOnboardingModal = showOnboardingModal;");
    expect(tail).toContain("window.testCapabilityConnection = testCapabilityConnection;");
    expect(tail).toContain("window.testAndSaveConnection = testAndSaveConnection;");
    expect(tail).toContain("window.updateConnectSummary = updateConnectSummary;");
    expect(tail).toContain(
      "window.startGoogleOAuthFlow         = typeof startGoogleOAuthFlow !== 'undefined' ? startGoogleOAuthFlow : null;",
    );
    expect(tail).toContain(
      "window.startMicrosoftOAuthFlow      = typeof startMicrosoftOAuthFlow !== 'undefined' ? startMicrosoftOAuthFlow : null;",
    );
    // blueprint-named consumer invariants
    expect(wordCount(tail, "updateConnectSummary"), "updateConnectSummary t1").toBe(1);
    expect(wordCount(wiz, "updateConnectSummary"), "updateConnectSummary w4").toBe(4);
    // onclick riders in head build HTML that calls the part at runtime
    // C101 rescue: one of the three escaped onclick riders moved with the
    // cards zone into connect-cards.js.
    // C108 rescue: the remaining two riders moved with the generic-wizard
    // zone into connect-generic.js — head now zero.
    expect((head.match(/onclick=\\"testAndSaveConnection\(/g) || []).length).toBe(0);
  });

  it("G6: both files parse (node --check)", () => {
    const ROOT = path.resolve(__dirname, "../../..");
    execFileSync("node", ["--check", HEAD], { timeout: 120000, cwd: ROOT, stdio: "pipe" });
    execFileSync("node", ["--check", PART], { timeout: 120000, cwd: ROOT, stdio: "pipe" });
  });

  it("G7: package.json knip.entry lists connect-oauth-test.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-oauth-test.js");
    expect(part.split("\n")[0]).toContain("AME Cycle 90");
    expect(part.split("\n")[0]).toContain("connect-oauth-test.js");
    expect(part).toContain("MUST load AFTER connect-tab.js");
  });
});
