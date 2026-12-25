/**
 * AME Cycle 12 (2026-10-18): connect-tab.js tail extraction contract.
 * AME Cycle 13 (2026-10-18): evolved to the 3-file chain (tab -> wizard -> tail).
 *
 * The verbatim tail family (Feedback FAB + HITL Approval Gate + the column-0
 * window auto-export blocks + email digest family + onboarding boot hook,
 * original lines 5079-5701) was extracted byte-for-byte from connect-tab.js
 * into connect-tail.js. All three are FLAT classic scripts (the "IIFE" comments
 * in connect-tab.js are cosmetic — the file parses flat, see cycle journal):
 * bare-name cross-references resolve through global lexical scope, which is
 * why the defer order in index.html is LOAD-BEARING.
 *
 * Guards:
 *  G1 — index.html defer order: exactly connect-email-wizard.js sits between
 *       connect-tab.js and connect-tail.js; no other defer script may intrude
 *       ([r46c carve] connect-onboarding.js was deleted 2026-11-22 — dead
 *       wizard-v2 trio; stay-deleted guard added in G3).
 *  G2 — byte round-trip: A + wizBody + "\n" + B + tailBody must reassemble the
 *       pinned pre-split artifact exactly (SHA-256 + byte length + line count),
 *       where A/B bracket the Cycle 13 CLI-banner seam inside head.
 *  G3 — no lost window exports: every `window.X = ...` binding that lived in
 *       the extracted region still exists in connect-tail.js or connect-tab.js.
 *  G4 — knip registry: package.json knip.entry must list connect-tail.js.
 *  G5 — seam sanity: head ends with `};` and the family anchors live in tail.
 *
 * FIXTURE NOTE (2026-10-18 03:0x, Brian):
 *  G2/G3 used to read `backups/connect-tab.js.pre-tail-split-20261018.bak`.
 *  `.gitignore:18` ignores `backups/`, so that file only ever existed on the
 *  machine that performed the split → the guard was **permanent red by
 *  construction** on every clean clone and on CI (ENOENT). Same defect class
 *  as the CI grep bug fixed in 77a0fb6f.
 *  Pinned values are derived from git history, not hand-written:
 *      git show 76076987^:src/renderer/js/connect-tab.js
 *  and verified `A + wizBody + "\n" + B + tailBody === that blob` byte-for-byte
 *  (266,146 B / 5,701 lines / sha256 0246af4e…7e07fa). The bytes are still
 *  pinned exactly as before; only the out-of-band fixture file is gone.
 *  If the legacy .bak happens to exist locally we byte-compare it too —
 *  extra proof, never required.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
// W64: declared lineage amendments (see _amendment-w64-connect-tab.js).
import amendmentPkg from "./_amendment-w64-connect-tab.js";
// [Ring 98] symmetric comment-sweep reduction (same as r20 Ring 96 fix)
import { stripSweep } from "../helpers/sweep1698-reverse.js";
import { OAUTH_BODY_126 } from "./helpers/oauth-pin-126.cjs";
import { ONBOARDING_BODY_131 } from "./helpers/onboarding-pin-131.cjs";
// AME C582: scope the shared W64 ledger to THIS artifact. r18/r19/r20 pin three
// different pre-split blobs; an amendment that only r18's blob reassembles
// (connect-tail.js) must not inflate r19/r20's expected byte/line count.
const AMENDMENTS = amendmentPkg.amendmentsFor("r18");
const { deltaBytes, deltaLines, applyAmendments, replayFrozen } = amendmentPkg;

const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const WIZ = path.join(RENDERER, "js/connect-email-wizard.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const LEGACY_BACKUP = path.resolve(__dirname, "../../../backups/connect-tab.js.pre-tail-split-20261018.bak");

const head = fs.readFileSync(HEAD, "utf8");
const tail = fs.readFileSync(TAIL, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

// The 6-line provenance header added on top of each extracted verbatim block.
const HEADER_LINES = 6;

// --- Pinned pre-split artifact (source of truth: git 76076987^) -------------
const PRE_SPLIT_SHA256 = "0246af4eb720e22fc24a28621f56c58039ed4975fe68d348177d58cb277e07fa";
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// THIS lineage total: -259 B / -1 line. HEAD_BYTES was re-based to 26887 at
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// 19 sites differ). Totals re-pinned to measured reassembly.
// [Ring 94 re-pin 2026-11-11] Measured live reassembly: 266,907 B / 5,734 NL.
// Drift attributed byte-exactly to git blob deltas (11-09 -> 11-11):
//   connect-generic    +2,369  (#1698 55dbee965)
//   connect-oauth-test +1,079  (#1698 +186, then 54572011a warn-trail restore +893)
//   connect-tail         +572  (#1698 comment-only)
//   connect-tab          +502  (#1698 comment-only)
//   connect-details      -617  (Boss-directed provider lineup c235bb184 / 672a1969e)
//                                                = +3,905 = the exact old G2 delta.
// #1698 is NOT comment-only on connect-generic.js — it hardened the API-key save
// path (restoreConnState() rollback + `result.success === false` handling so a
// rejected key can no longer render a green "Connected!" screen). That is real
// behaviour on main, so this is a RE-PIN (same class as r150 f3b63f4fe same day),
// not a reverse-strip: stripSweep() was tried first and conflicts with declared
// amendment W1110-A53a, whose `from` text legitimately contains a #1698 comment.
const PRE_SPLIT_BYTES = 261166; // [2026-12-20 re-pin, Hugo — email disconnect + duplicate-password fix (wizard body changed; rebuilt 264067B measured live vs 262894)] , was 259074; // [2026-12-20 re-pin, Hugo — email connect UX (wizard mojibake + dead OAuth option removal, -589B shared wizBody); rebuilt 262894B measured live] was 259663; // [2026-12-19 re-pin, Eric — proactive email check: default 4x/day + preset/custom times UI (+1115B measured on the shared wizBody+tail) — rebuilt 263228B] was 258293; // [2026-12-19 re-pin, Eric — Gmail connector fix: gmail card opens the email wizard; wizard scope guard; IMAP connect registers the account (+2334B measured on the shared wizBody)] was 255913; // #4563 (2026-11-24) R4563-R1: connect-tail.js "Always Allow" now sends the args it rendered (+279B/+2L, declared) → 255634 + 279. #beat1948 ONE-SHOT re-pin (OPS lineage-pins-r18-r24-reconciled, r18 leg): rebuilt at f5e81587b = 256069B = 255634 + ledger delta 435. TWO stale r18 amendments retired (their to-regions rewritten in live source by the tail commits; governance = R46B-C2/O2/T1 precedent): D1131-A1 (+210B/+6L, to-region rewritten by #4451/#4452 assertIpcOk) and R46E-R3 (+144B/+2L, comment rewritten by #4479/#4481); both folded into this pin, D1131-A1 now appliesTo:[], R46E-R3 now r19-only. Hunk attribution (dumped rebuilt vs pinned .bak, 7 hunks, +2559B): 7e6a666dc #4460 oauth-test onboarding-gate; e11c1b5c9 #4451, ebd3ebed9 #4452, b91d32da1 #4479, 34813fe14 #4481 tail assertIpcOk/stacked-approval family. connect-tab.js untouched in window — zero amendments declared over it, no double-count. was 252721. [2026-11-24 06:45] #4538 declared as R4538-R1 (+1252B/+19L) — expected 257321B, measured.
const PRE_SPLIT_LINES = 5698; // [2026-12-20 re-pin, Hugo — email disconnect + duplicate-password fix (rebuilt 5733NL measured live vs 5714)] , was 5669; // [2026-12-20 re-pin, Hugo — email connect UX (-2 lines shared wizBody; rebuilt 5714NL)] was 5671; // [2026-12-19 re-pin, Eric — proactive email check: default 4x/day + preset/custom times UI (+16 lines measured; rebuilt 5712NL)] was 5651; // [2026-12-19 re-pin, Eric — Gmail connector fix: gmail card opens the email wizard; wizard scope guard; IMAP connect registers the account (+43 lines measured on the shared wizBody)] was 5608; // #4563 (2026-11-24) R4563-R1 same change as the byte pin: measured rebuilt NL = 5616 = 5608 + 8 declared. was 5605
// W64 (2026-10-18): revision pin AFTER the 3 declared W64 amendments.
// AME C582 (SET-11): re-anchored after declared amendment AME-C582-A1
// (connect-tail.js markAccountVip: YOY.email.vipAdd → YOY.emailMemory.vipAdd).
// Re-anchor rule: the ledger entry above carries the id, this pin carries the
// matching C-number — an undeclared same-length edit still fails here.
// [2026-12-22 re-pin, Hugo — W5 open-items aging: 'Needs your reply' panel shows age + stale tag; ledger W5AGE-A1 declared; rebuilt measured live 271475B] was 1078c746…
const POST_AMENDMENT_SHA256 = "2d6f0c603af9c67cc1ec831eee024bf85bdd2459789921eb146d1781200f0750"; // [2026-12-22 re-pin, Hugo — Extensions 6-bug fix: wizard calls extRefreshAccounts() after connect (ledger EXT6BUG-A1 declared); rebuilt measured live 271348B/5852NL] // [2026-12-21 re-pin, Hugo — VIP list UI on the connected-email screen (list + add + remove via emailMemory.vipList/vipAdd/vipRemove), ledger VIPUI-A1/A2 declared; rebuilt measured live 268878B] was f561b48b…; // [2026-12-20 re-pin, Hugo — email disconnect + duplicate-password fix rebuilt measured live 264067B/5733NL] was 3429719646 // [2026-12-20 re-pin, Hugo — email connect UX rebuild measured live 262894B/5714NL] was 4354b048…; // [2026-12-19 re-pin, Eric — proactive email check: default 4x/day + preset/custom times UI (rebuilt 263228B/5712NL measured live)] was 0bb01855…; // [2026-12-19 re-pin, Eric — Gmail connector fix: gmail card opens the email wizard; wizard scope guard; IMAP connect registers the account. Measured live rebuild 262067B/5696NL. was 78a4e65b…] // [A6 internal:tool-approval-denied-path re-pin 2026-12-10] W64-A17 declared (r18 only): connect-tail.js respond() now answers main BEFORE removing the approval overlay and never throws out of the click handler. Rebuilt artifact measured 259728B (= 255913 + declared ledger delta) / 5653NL and hashes to this value; byte + line assertions matched the declared delta before this sha was re-pinned. PREVIOUS: 399a1cb9… [w-inj1 re-pin 2026-12-01] W64-A13..A16 (+327B/+14L) 258317B / 5630NL.

// Cycle 13 seam: the wizard family was carved from the MIDDLE of head.
const SEAM_MARK = "\n      // ── CLI Auth Wizard ──";

/** Rebuild the pre-split artifact from the live files. */
function rebuildArtifact() {
  const tailBody = tail.split("\n").slice(HEADER_LINES).join("\n");
  const wizBody = fs.readFileSync(WIZ, "utf8").split("\n").slice(HEADER_LINES).join("\n");
  // Cycle 14: the email-memory family + SC/QA riders were carved next, from
  // the tail of B — the artifact now reassembles with memBody in the chain
  // (pins below are UNCHANGED: A+wiz+"\n"+B+memBody+tailBody still hashes to
  // PRE_SPLIT_SHA256, proven at extraction time via node -e).
  const memBody = fs
    .readFileSync(path.join(RENDERER, "js/connect-email-memory.js"), "utf8")
    .split("\n")
    .slice(HEADER_LINES)
    .join("\n");
  // Cycle 108 (2026-10-20): the generic-wizard family (6 fns, pre-C108 head
  // L1270-1586) was carved into connect-generic.js — and the Cycle 12/13 seam
  // marker (CLI Auth Wizard banner) moved WITH the zone. Recover the seam by
  // reassembling a virtual pre-cut head first (genericBody spliced back at
  // the renderMacApps anchor), then split A/B on it exactly as before.
  // Pins UNCHANGED — proven by c108-rebase.cjs at rebase time.
  const genericBody = fs
    .readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8")
    .split("\n")
    .slice(7)
    .join("\n");
  // C120 re-base (C123): renderMacApps moved into connect-render.js —
  // build the virtual C119-epoch head first (renderBody at reopenOnboarding,
  // junction \n normalized), then splice genericBody at renderMacApps.
  const renderBody18 = fs
    .readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8")
    .split("\n")
    .slice(10)
    .join("\n");
  const r120 = head.indexOf("function reopenOnboarding() {");
  if (r120 < 0) throw new Error("reopenOnboarding anchor missing in head");
  const vh0 = head.slice(0, r120).replace(/\n$/, "") + renderBody18 + "\n" + head.slice(r120);
  const rIdx18 = vh0.indexOf("function renderMacApps() {");
  if (rIdx18 < 0) throw new Error("renderMacApps anchor missing in virtual head");
  let vh = vh0.slice(0, rIdx18) + genericBody + vh0.slice(rIdx18);
  // C126 re-base (C127): zoneB OAuth saves carved out of the live head — splice
  // oauthBody126 (10-line header stripped) back at the scConnectApp anchor so
  // the rebuild restores pre-C126 bytes. Pins UNCHANGED.
  const oauthBody126 = OAUTH_BODY_126;
  const sc126 = vh.indexOf("async function scConnectApp(appId) {");
  if (sc126 !== vh.lastIndexOf("async function scConnectApp(appId) {"))
    throw new Error("scConnectApp anchor missing/dup");
  vh = vh.slice(0, sc126) + oauthBody126 + "\n" + vh.slice(sc126);
  // C131 re-base: onboarding trio (L868-994, 5,416B) now lives in
  // connect-onboarding.js — splice it back (9-line header stripped) at the
  // [r46e 2026-11-22, row 46 step 4] anchor migrated: the wizard-v2 ob- trio
  // (obSetStep/obToggleKeyVisibility/selectObProvider) was deleted from the head
  // (dead ids: zero ob-step-*/ob-api-key-input/ob-provider-grid elements exist in
  // src; wizard v3 owns the modal). The C131 splice now re-inserts the onboarding
  // body at the next surviving head decl.
  // anchor, junction-normalized (-1 trailing NL + zone + 1 NL), so
  // the rebuild reaches the pinned pre-C131 head (55,097B / sha 0179b532…).
  const onbBody131 = ONBOARDING_BODY_131;
  // C632 re-base: scan/security family (168L, CHARLES banner + 6 fns) now
  // lives in connect-scan.js — splice it back (9-line header stripped) at the
  // scConnectCustomApp anchor; zone self-carries its trailing NL, no junction fixup.
  const scanBody632 = fs
    .readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8")
    .split("\n")
    .slice(9)
    .join("\n");
  const scc632 = vh.indexOf("async function scConnectCustomApp(");
  if (scc632 < 0) throw new Error("scConnectCustomApp anchor missing");
  vh = vh.slice(0, scc632) + scanBody632 + vh.slice(scc632);
  // C134 re-base: perm-wizard family (L57-238, 8,444B line-block) now lives in
  // connect-perm-wizard.js — splice it back (9-line header stripped) before the
  // onFileAccessToggle anchor; zone self-carries its trailing NL, no junction fixup.
  const wizBody134 = fs
    .readFileSync(path.join(RENDERER, "js/connect-perm-wizard.js"), "utf8")
    .split("\n")
    .slice(9)
    .join("\n");
  const fat134 = vh.indexOf("function onFileAccessToggle() {");
  if (fat134 < 0) throw new Error("onFileAccessToggle anchor missing");
  vh = vh.slice(0, fat134) + wizBody134 + vh.slice(fat134);
  // C631 re-base: provider-hint trio (2,213B incl. trailing blank line) now
  // lives in connect-hints.js — splice it back (9-line header stripped)
  // before the openConnectWizard anchor; zone self-carries its trailing NL.
  const hintsBody631 = fs
    .readFileSync(path.join(RENDERER, "js/connect-hints.js"), "utf8")
    .split("\n")
    .slice(9)
    .join("\n");
  const ocw631 = vh.indexOf("function openConnectWizard(appId) {");
  if (ocw631 < 0) throw new Error("openConnectWizard anchor missing");
  vh = vh.slice(0, ocw631) + hintsBody631 + vh.slice(ocw631);

  const ob131 = vh.indexOf("function refreshPersonalityPreview() {");
  if (ob131 < 0 || ob131 !== vh.lastIndexOf("function refreshPersonalityPreview() {"))
    throw new Error("refreshPersonalityPreview anchor missing/dup (r46e migration)");
  vh = vh.slice(0, ob131).replace(/\n$/, "") + onbBody131 + "\n" + vh.slice(ob131);
  const s = vh.indexOf(SEAM_MARK);
  if (s < 0) throw new Error("Cycle 12/13 seam marker not found in virtual pre-cut head");
  const A = vh.slice(0, s + 1);
  // Cycle 92 (2026-10-20): the buildCapabilityGroups single function (pre-C92
  // head L548-1184, 637L/21,187B, zero closure deps) was carved into
  // connect-capability.js. Rebuild gains the capabilityBody splice, inserted
  // before cancelMilestone (the decl moved to the part, so the RIGHT anchor
  // is the post-zone head line). Pins UNCHANGED — c92-pins proof at cut time.
  const capabilityBody = fs
    .readFileSync(path.join(RENDERER, "js/connect-capability.js"), "utf8")
    .split("\n")
    .slice(7)
    .join("\n");
  // Cycle 101 (2026-10-20): the Z-D card family (renderBizAppRow/renderBiz-
  // Categories + EMAIL/CAL_PROVIDERS + SC_GROUPS + renderCalendarWizardStep1/2
  // + renderCapabilityCard — pre-C101 head L1078-1553, 476L) was carved into
  // connect-cards.js. The zone sat immediately BEFORE the MCP picker banner,
  // so the mid-head flank reassembles with cardsBody spliced at that banner.
  // Pins are UNCHANGED: proven by c101-rebase.cjs at cut time.
  const cardsBody = fs.readFileSync(path.join(RENDERER, "js/connect-cards.js"), "utf8").split("\n").slice(7).join("\n");
  const cIdx = A.indexOf("function cancelMilestone() {");
  if (cIdx < 0) throw new Error("cancelMilestone anchor missing in A");
  const cIdx2 = A.indexOf("// ── MCP Connection Method Picker ──────────────────────────────");
  if (cIdx2 < 0) throw new Error("MCP banner anchor missing in A");
  const A_pre = A.slice(0, cIdx) + capabilityBody + A.slice(cIdx, cIdx2) + cardsBody + A.slice(cIdx2);
  const B = vh.slice(s + 1);
  // Cycle 90 (2026-10-20): the oauth+test family (5 fns, pre-C90 head
  // L3781-4053) was carved from the mid-tail of B into connect-oauth-test.js.
  // The zone sits BETWEEN the OB_PROVIDERS close and `function toggleBizCat` —
  // so B reassembles as B_left + oauthBody + B_right at that anchor.
  // Pins are UNCHANGED: the spliced rebuild still hashes to POST_AMENDMENT_SHA256.
  const oauthBody = fs
    .readFileSync(path.join(RENDERER, "js/connect-oauth-test.js"), "utf8")
    .split("\n")
    .slice(8)
    .join("\n");
  // Cycle 91 (2026-10-20): the capability-details family (showCapabilityDetails,
  // showMilestone, OB_PROVIDERS — pre-C91 head L3141-3780) was carved next from
  // B into connect-details.js. The zone sat immediately BEFORE the oauth zone
  // (both anchored on `function toggleBizCat`), so B reassembles as
  // B_left + detailsBody + oauthBody + B_right. Pins are UNCHANGED: proven via
  // node -e at extraction time (c91-pins2.cjs) — the spliced rebuild still
  // hashes to POST_AMENDMENT_SHA256.
  const detailsBody = fs
    .readFileSync(path.join(RENDERER, "js/connect-details.js"), "utf8")
    .split("\n")
    .slice(7)
    .join("\n");
  const TOGGLE = "function toggleBizCat(id) {";
  const tIdx = B.indexOf(TOGGLE);
  if (tIdx < 0) throw new Error("toggleBizCat anchor not found in B");
  const B_left = B.slice(0, tIdx);
  const B_right = B.slice(tIdx);
  return {
    A,
    B,
    B_left,
    B_right,
    wizBody,
    memBody,
    tailBody,
    oauthBody,
    detailsBody,
    rebuilt: A_pre + wizBody + "\n" + B_left + detailsBody + oauthBody + B_right + memBody + tailBody,
  };
  // NOTE (C108): A and B are now slices of the VIRTUAL pre-cut head (they
  // bracket the seam inside genericBody); every pin below still targets the
  // same pinned artifacts, so "head === A + B" no longer holds literally —
  // the lineage sanity is carried by the pin hashes instead.
}

describe("AME Cycle 12: connect-tail.js extraction (wiring + lossless)", () => {
  it("G1: index.html loads connect-tail.js immediately AFTER connect-tab.js", () => {
    const tagMain = '<script defer src="js/connect-tab.js"></script>';
    const tagTail = '<script defer src="js/connect-tail.js"></script>';
    expect(html).toContain(tagMain);
    expect(html).toContain(tagTail);
    const iMain = html.indexOf(tagMain);
    const iTail = html.indexOf(tagTail);
    expect(iTail).toBeGreaterThan(iMain);
    // Cycle 13: connect-email-wizard.js sits between them BY DESIGN. Cycle 14:
    // connect-email-memory.js sits between wizard and tail BY DESIGN too. The
    // chain tab -> wizard -> memory -> tail must stay adjacent: no OTHER defer
    // script intrudes.
    const between = html.slice(iMain + tagMain.length, iTail);
    // Cycle 90: connect-oauth-test.js sits between tab and wizard BY DESIGN.
    // Cycle 91: connect-details.js sits between oauth and wizard BY DESIGN.
    // Cycle 92: connect-capability.js sits between tab and oauth BY DESIGN.
    // Cycle 101: connect-cards.js sits immediately after tab BY DESIGN —
    // the cards family originally preceded the MCP picker banner in the
    // head, so tab -> cards -> capability preserves original zone order.
    // #1789 (e0a08ff02, 2026-11-12): onboarding-wizard.js (v3 wizard markup
    // controller) sits immediately AFTER connect-onboarding BY DESIGN.
    // r46c (2026-11-22): connect-onboarding.js DELETED (dead wizard-v2 trio) —
    // its tag left index.html with the file; chain is render -> wizard-v3 -> oauth.
    // Cycle 126: connect-oauth.js (OAuth saves) sits immediately after onboarding BY DESIGN.
    // Cycle 134: connect-perm-wizard.js sits immediately after oauth BY DESIGN.
    // Cycle 631: connect-hints.js (provider-hint trio) sits immediately before tail BY DESIGN.
    // Cycle 632: connect-scan.js sits immediately after tab BY DESIGN (scan/security
    // family originally opened the head body; tab -> scan preserves zone order).
    const allowed =
      '<script defer src="js/connect-scan.js"></script>\n    <script defer src="js/connect-render.js"></script>\n    <script defer src="js/onboarding-wizard.js"></script>\n<script defer src="js/connect-oauth.js"></script>\n    <script defer src="js/connect-perm-wizard.js"></script>\n    <script defer src="js/connect-cards.js"></script>\n    <script defer src="js/connect-generic.js"></script>\n    <script defer src="js/connect-capability.js"></script>\n    <script defer src="js/connect-oauth-test.js"></script>\n    <script defer src="js/connect-details.js"></script>\n    <script defer src="js/connect-email-wizard.js"></script>\n    <script defer src="js/connect-email-memory.js"></script>\n    <script defer src="js/connect-hints.js"></script>';
    expect(between.trim()).toBe(allowed.trim());
  });

  it("G2: A + wizBody + newline + B + tailBody reassembles the pinned pre-split artifact exactly", () => {
    const { A, B, rebuilt } = rebuildArtifact();

    // Lineage sanity (C108): A/B bracket the seam inside the VIRTUAL pre-cut
    // head — vh === A + B, and vh reassembles head losslessly around the
    // carved generic zone (proven by the renderMacApps splice + pins).

    // Byte length + SHA-256 + newline count: a byte-for-byte proof.
    // Expected size = pinned artifact + the DECLARED amendment delta.
    expect(Buffer.byteLength(rebuilt, "utf8")).toBe(PRE_SPLIT_BYTES + deltaBytes(AMENDMENTS));

    // `wc -l` semantics: count newline chars (split() is one longer when the
    // file ends with a trailing newline).
    expect((rebuilt.match(/\n/g) || []).length).toBe(PRE_SPLIT_LINES + deltaLines(AMENDMENTS));
    // [2026-11-24 06:45] POST_AMENDMENT_SHA256 was declared at the top of this file but never
    // asserted anywhere — the ledger claimed a sha pin sat on top of the byte/count checks while
    // nothing enforced it (same "a pin that is not read is a report" class as today's r18 red).
    // It is enforced here now; any future amendment must re-pin it with the measured value.
    expect(crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex")).toBe(POST_AMENDMENT_SHA256);
    // W64: every declared amendment must actually be applied, and its
    // pre-image must be gone. An unapplied site leaves `from` behind; a
    // fabricated ledger entry leaves `to` missing. Delta is derived from the
    // ledger, never hardcoded, so undeclared drift cannot hide in a magic number.
    for (const a of AMENDMENTS) {
      if (a.type === "EPOCH") continue; // [C762] epoch carries no live pre-image
      expect(a.why, `amendment ${a.id} needs a recorded reason`).toBeTruthy();
      expect(rebuilt, `amendment ${a.id} not applied`).toContain(a.to);
      // C743: `to` may legitimately contain `from` (W64-A3 after the
      // 23e50563c reformat flattened indentation: the await block is a
      // substring of its own try-block replacement). Strip the applied
      // replacement before checking the pre-image, so an UNAPPLIED
      // amendment still reds while a applied one cannot self-match.
      const remainder = a.to.includes(a.from) ? rebuilt.split(a.to).join("") : rebuilt;
      expect(remainder, `amendment ${a.id} pre-image still present`).not.toContain(a.from);
    }

    // Extra, never required: byte-compare the legacy gitignored .bak if a
    // previous split run left one on this machine.
    // [Ring 98] The .bak predates #1698 AND the Connected-badge-strip feature
    // (which replaced the PRO toast button — real code evolution). stripSweep
    // neutralises the comment lane, but the badge strip is a pin-ownership
    // decision for the connect family, NOT something a comment-strip can
    // honestly paper over. Replay is opt-in (same governance as r20 Ring 96).
    if (fs.existsSync(LEGACY_BACKUP) && process.env.YOY_LEGACY_BAK_REPLAY === "1") {
      // [C762 re-pin] the .bak predates the 23e50563c Prettier epoch, so a raw
      // byte compare can never pass again. replayFrozen applies the classic
      // amendments, then demands token-level equality modulo the punctuation
      // classes licensed by C762-R1 — the frozen chain stays provable.
      // [Ring 98] stripSweep on BOTH sides: the frozen .bak predates #1698,
      // so its comment lanes differ from live by exactly the sweep. Symmetric
      // reduction keeps genuine code deltas loud (same fix as r20 Ring 96).
      expect(
        replayFrozen(rebuilt, fs.readFileSync(LEGACY_BACKUP, "utf8"), AMENDMENTS, {
          strip: stripSweep,
        }),
      ).toBe(true);
    }
  });

  it("G3: every window export from the extracted region survives", () => {
    const exportRe = /^window\.([A-Za-z_$][\w$]*)\s*=/gm;
    // Derive the artifact from the three live files — no external fixture.
    const { rebuilt } = rebuildArtifact();

    const seam = rebuilt.indexOf("// ── Auto-export to window");
    expect(seam).toBeGreaterThan(0);
    const region = rebuilt.slice(seam);
    const names = new Set();
    let m;
    while ((m = exportRe.exec(region)) !== null) names.add(m[1]);
    expect(names.size).toBeGreaterThan(50); // sanity floor: the block is large
    // [r46c 2026-11-22] connect-onboarding.js deleted (dead wizard-v2 trio;
    // declared in the ledger as R46C-R1). Its three auto-export riders left
    // connect-tail.js with the file — carved here, same governance as C131.
    const R46C_CARVED = new Set(["obConnectKey", "obKeyInputChanged", "obNextStep"]);
    // the riders never re-enter `rebuilt` (it is reassembled from live files,
    // post-deletion) — their existence is pinned by the LEDGER pre-image, not here.
    const R46C_R1 = AMENDMENTS.find((a) => a.id === "R46C-R1");
    expect(R46C_R1, "ledger R46C-R1 declares the deleted riders").toBeTruthy();
    const both = head + tail;
    // [r46e 2026-11-22, row 46 step 4] wizard-v2 ob- trio deleted from the head
    // (obSetStep/obToggleKeyVisibility/selectObProvider + their 3 tail riders,
    // head -1337B/-38L + tail -135B/-3L): dead ids - zero ob-step-*/ob-api-key-
    // input/ob-provider-grid elements exist in src; wizard v3 owns the modal.
    const R46E_CARVED = new Set(["obSetStep", "obToggleKeyVisibility", "selectObProvider"]);
    const R46E_R1 = AMENDMENTS.find((a) => a.id === "R46E-R1");
    const R46E_R2 = AMENDMENTS.find((a) => a.id === "R46E-R2");
    expect(R46E_R1, "ledger R46E-R1 declares the head trio deletion").toBeTruthy();
    const R46E_R5 = AMENDMENTS.find((a) => a.id === "R46E-R5");
    expect(R46E_R5, "ledger R46E-R5 declares the tail rider deletion").toBeTruthy();
    for (const gone of R46E_CARVED) {
      expect(R46E_R5.from, gone + " rider deletion pinned in ledger R46E-R5 (r46e)").toContain("window." + gone + " ");
      expect(
        (both.match(new RegExp("\\b" + gone + "\\b", "g")) || []).length,
        gone + " must stay deleted everywhere",
      ).toBe(0);
    }
    for (const gone of R46C_CARVED) {
      expect(R46C_R1.from, `${gone} deletion pinned in ledger R46C-R1 (r46c)`).toContain(`window.${gone} `);
      expect(both.includes(`window.${gone}`), `${gone} stays deleted from the live files (r46c)`).toBe(false);
      expect(tail.includes(`= ${gone};`), `${gone} rider stays deleted (r46c)`).toBe(false);
    }
    for (const n of names) {
      // Double-escaped on purpose: `\.`/`\s` in a template literal cook to
      // `.`/`s`, which would silently neuter this assertion.
      expect(both).toMatch(new RegExp(`^window\\.${n}\\s*=`, "m"));
    }
  });

  it("G4: package.json knip.entry lists connect-tail.js", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-tail.js");
  });

  it("G5: seam sanity (head closes its last statement; family anchors on tail side)", () => {
    // Original line 5078 ended the last head-side function expression with `};`
    // — the seam must not cut a statement in half (G2 already proves bytes;
    // this makes the intent readable for the next splitter). Cycle 14: the
    // email-memory carve moved the file end again — head now closes with a
    // plain function declaration `}` (original L4103); accept either closer.
    expect(/[};]\s*$/.test(head)).toBe(true);
    expect(tail).toContain("FEEDBACK FAB");
    expect(tail).toContain("_loadDigestSettingsIntoWizard");
    expect(head).not.toContain("FEEDBACK FAB");
  });
});
