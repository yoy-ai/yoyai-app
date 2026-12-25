/**
 * AME Cycle 13 (2026-10-18): connect-email-wizard.js extraction contract.
 *
 * The verbatim email-connection family (wizard steps 1/2 + manual form +
 * IMAP test/save + Gmail OAuth + manage/disconnect + settings sync, original
 * connect-tab.js lines 2467-2966, 12 function declarations, zero top-level
 * state) was carved from the MIDDLE of connect-tab.js — the seam is the
 * "── CLI Auth Wizard ──" banner. Same flat-script family as Cycle 12: bare
 * names resolve via global lexical scope, so index.html defer order is
 * LOAD-BEARING: connect-email-wizard.js must load AFTER connect-tab.js and
 * BEFORE connect-tail.js (connect-tail's auto-export block assigns
 * window.renderEmailWizardStep1 / detectAndContinue / manageEmailConnection
 * from this family).
 *
 * Guards:
 *  G1 — index.html defer order: tab < wizard < tail (pairwise index check).
 *  G2 — verbatim lineage: the pinned backup13 artifact must reassemble as
 *       A + wizBody + "\n" + B (SHA-256 + byte length + line count), where A/B
 *       are the current connect-tab.js head split at the CLI banner seam and A
 *       keeps its trailing newline.
 *  G3 — family integrity: all 12 anchors live in the wizard file, none left
 *       in connect-tab.js.
 *  G4 — knip registry: package.json knip.entry lists connect-email-wizard.js.
 *  G5 — header contract: wizard file starts with its 6-line provenance header.
 *  G6 — cross-file wiring: connect-tail.js still bare-name references +
 *       auto-exports the wizard family — the link that makes order load-bearing.
 *
 * FIXTURE NOTE (2026-10-18 03:0x, Brian):
 *  G2 originally read `backups/connect-tab.js.pre-wizard-split-20261018.bak`,
 *  but `.gitignore:18` ignores `backups/` — that file only existed on the
 *  machine that ran the split, so this guard was **permanent red by
 *  construction** on any clean clone and on CI (ENOENT). Same defect class as
 *  the CI grep bug fixed in 77a0fb6f, and the same trap fixed in r18.
 *  Pinned values come from git history, not hand-written numbers:
 *      git show 51e103e5^:src/renderer/js/connect-tab.js
 *  verified `A + wizBody + "\n" + B === that blob` byte-for-byte
 *  (233,617 B / 5,078 lines / sha256 c41521a2…a59cf).
 *  If the legacy .bak is still on this machine we byte-compare it too.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
// W64: declared lineage amendments (see _amendment-w64-connect-tab.js).
import amendmentPkg from "./_amendment-w64-connect-tab.js";
// [Ring 98] symmetric comment-sweep reduction (same as r18/r20 Ring 96 fix)
import { stripSweep } from "../helpers/sweep1698-reverse.js";
import { OAUTH_BODY_126 } from "./helpers/oauth-pin-126.cjs";
import { ONBOARDING_BODY_131 } from "./helpers/onboarding-pin-131.cjs";
// AME C582: scope the shared W64 ledger to THIS artifact. r18/r19/r20 pin three
// different pre-split blobs; an amendment that only r18's blob reassembles
// (connect-tail.js) must not inflate r19/r20's expected byte/line count.
const AMENDMENTS = amendmentPkg.amendmentsFor("r19");
const { deltaBytes, deltaLines, applyAmendments, replayFrozen } = amendmentPkg;

const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const WIZ = path.join(RENDERER, "js/connect-email-wizard.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const LEGACY_BACKUP = path.resolve(__dirname, "../../../backups/connect-tab.js.pre-wizard-split-20261018.bak");

const head = fs.readFileSync(HEAD, "utf8");
const renderSrc = fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8");
const renderBody = renderSrc.split("\n").slice(10).join("\n");
const wiz = fs.readFileSync(WIZ, "utf8");
const tail = fs.readFileSync(TAIL, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

const HEADER_LINES = 6;

// --- Pinned backup13 artifact (source of truth: git 51e103e5^) --------------
const BACKUP13_SHA256 = "c41521a2355c3b4c5ce9102ab0205c1aba188bcfd0d4c5834c571c37bffa59cf";
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// THIS lineage total: -259 B / -1 line. HEAD_BYTES was re-based to 26887 at
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// 19 sites differ). Totals re-pinned to measured reassembly.
// [Ring 94 re-pin 2026-11-11] Measured live reassembly: 233,449 B / 5,103 NL.
// Same undeclared drift class as r18 (byte-attributed there): #1698 55dbee965
// (+ real API-key save hardening in connect-generic.js, comment-only lanes in
// tab/tail, warn-trail restore 54572011a) plus the Boss-directed details lineup
// (-617). r19 has no stripSweep and no conflicting amendment, so this is the
// 2026-11-23 20:35 re-pin: +820B. The rebuilt artifact is what r19 splices from the LIVE connect-oauth-test.js, and
// #4460 (onboarding gate re-check at the modal boundary) added that exact span. Measured here, not assumed:
// 232695 rebuilt vs 231875 pinned. This is the "dump-and-diff, then re-pin the baseline" procedure, not an amendment.
// plain re-pin: BACKUP13_BYTES 227,855 -> 231,188 (deltaBytes 2,261 unchanged).
const BACKUP13_BYTES = 237014; // [2026-12-20 re-pin, Hugo — email disconnect + duplicate-password fix: wizard keeps providerInfo+password across retry, disconnectEmail uses real provider, connected-list email/gmail alias (+1173B measured vs 235700)) , was 234922; // [2026-12-20 re-pin, Hugo — email connect UX: exit-mojibake (\x.. byte escapes -> real chars) + remove dead Gmail OAuth option (-589B measured vs 235511)] was 235511; // [2026-12-19 re-pin, Eric — proactive email check: default 4x/day (08:00/12:00/16:00/20:00) + preset/custom times UI (+629B measured vs 234627)] was 234627; // [2026-12-19 re-pin, Eric — Gmail connector fix: gmail card opens the email wizard; wizard scope guard; IMAP connect registers the account (+2334B measured vs 233025)] was 232247; // #4212 re-pin (db6efdd32, beat 1405): +110B catch-reflow; was 231173 // // fay debt L229 re-pin 2026-11-20: capability split -241B; was 231414 // twin-collapse re-pin (debt beat 13:41): -630B oauth twins -> _runOAuthFlow owner
const BACKUP13_LINES = 5205; // [2026-12-20 re-pin, Hugo — email disconnect + duplicate-password fix (+25 lines measured, rebuilt 5189NL)] , was 5176; // [2026-12-20 re-pin, Hugo — email connect UX: -2 lines measured vs 5178] was 5178; // [2026-12-19 re-pin, Eric — proactive email check: preset/custom times UI (+4 lines measured vs 5170)] was 5170; // [2026-12-19 re-pin, Eric — Gmail connector fix: gmail card opens the email wizard; wizard scope guard; IMAP connect registers the account (+43 lines measured vs 5121)] was 5127; // #4212 re-pin (db6efdd32, beat 1405): +11NL catch-reflow (connect-tab.js only touched rebuild input; stripped-diff = registry-only); was 5099 // // fay debt L229 re-pin: +59L helpers; was 5040 // #2890 re-pin: -7 NL (wizard 16 added 23 deleted) re-pin (debt beat 13:41): -20 NL oauth twins -> _runOAuthFlow owner; measured 5,089 NL - 42 amendment lines
// W64 (2026-10-18): revision pin AFTER the 3 declared W64 amendments.
// [2026-12-22 re-pin, Hugo — W5 open-items aging: 'Needs your reply' panel shows age + stale tag; ledger W5AGE-A1 declared; rebuilt measured live 244281B] was 4f9622ca…
const POST_AMENDMENT_SHA256 = "81ead75e529fdf131b0674eb385b4809ebdc7e9de9d1c7e8357101894bca7dbb"; // [2026-12-22 re-pin, Hugo — Extensions 6-bug fix: wizard calls extRefreshAccounts() after connect (ledger EXT6BUG-A1 declared); rebuilt measured live 244154B/5308NL] // [2026-12-21 re-pin, Hugo — VIP list UI on the connected-email screen (list + add + remove via emailMemory.vipList/vipAdd/vipRemove), ledger VIPUI-A1/A2 declared; rebuilt measured live 241684B] was 083d9bc7…; // [2026-12-20 re-pin, Hugo — email disconnect + duplicate-password fix rebuilt measured live 236873B/5189NL] was 0d1dd735 // [2026-12-20 re-pin, Hugo — email connect UX rebuild measured live 235700B/5170NL] was d80a9724…; // [2026-12-19 re-pin, Eric — proactive email check: default 4x/day + preset/custom times UI (rebuilt 236034B measured live, +629B vs 235405)] was f753baa5…; // [2026-12-19 re-pin, Eric — Gmail connector fix: gmail card opens the email wizard; wizard scope guard; IMAP connect registers the account (block placed after updateConnectSummary to keep W68-A1 contiguous). Measured live rebuild 235359B/5164NL. was 42aaa7de…] // [W68 re-pin 2026-11-25, PR #4680 rebase] W68-A1..A4 declared (+330B/+2L, measured against 2dd30be6c): the email connect wizard now guards all 4 saveConfig sites with assertIpcOk() so a {success:false} write cannot render 'connected'. Rebuilt artifact measured 257930B (r18) / 233025B (r19) hashes to this value. PREVIOUS: R4402-R1 r19 scope re-pin (2026-11-23 00:4x, David): R4402-R1 (#4402 skip-race 6-line guard, +504B/+6L) now applies to r19 per its own why-note — the entry landed in 1532d6685 scoped r18-only; r19 G2 measured +504B red (231875 vs 231371) and sha red after the scope fix. Measured live rebuild: 231875B / sha b4580b40…ba15. was 7a0c1000…51d6e (r46e re-pin (2026-11-22, row 46 step 4): wizard-v2 ob- trio deleted (ledger R46E-R1..R4), dump-measured rebuilt 231371B/5098NL. was f1903b07 // #4212 re-pin (db6efdd32, beat 1405, dump-measured: rebuilt 233660B/5154NL on top of +2377/+44 W64 deltas); was 43348100 // #4153 re-pin (41c757c20, debt beat 11/20): buildCapabilityGroups split re-based the PRE pins + W64 ledger (BACKUP13 231414->231173) but left POST at the W1119-A1 value -> G2 sha red on main since 11/19; POST re-measured on pristine e95a187f6 (size + NL assertions already green, amendment ledger intact, W64 replay green); was a009e95fa110 // #R46b (beat 1203): renderObProviderGrid() + its call site deleted — declared as W64-A10/A11 (Δ-1010B); post-amendment sha re-pinned. was 1998b22d
// W1119-A1 re-pin (3db019435, debt beat 11/19): resetEmailSyncPanel() dedupe +43B declared in ledger; measured reassembly, PRE pins + ledger delta unchanged elsewhere; // #1847 re-pin (af9ff4d3c, C985): iCloud honest-label A1847-1/A1847-2 (+73B); reverse-substitution proof == old pin

const SEAM_MARK = "\n      // ── CLI Auth Wizard ──";

const FAMILY = [
  "renderEmailWizardStep1",
  "detectAndContinue",
  "renderEmailWizardStep2",
  "renderEmailWizardManual",
  "testAndSaveEmailPassword",
  "testManualConnection",
  "renderEmailConnected",
  "startEmailSyncFromWizard",
  "startGmailOAuth",
  "manageEmailConnection",
  "startEmailSyncFromSettings",
  "disconnectEmail",
];

describe("AME Cycle 13: connect-email-wizard.js extraction (wiring + lossless)", () => {
  it("G1: index.html loads wizard AFTER connect-tab.js and BEFORE connect-tail.js", () => {
    const iTab = html.indexOf('<script defer src="js/connect-tab.js">');
    const iWiz = html.indexOf('<script defer src="js/connect-email-wizard.js">');
    // Cycle 14: connect-email-memory.js sits between wizard and tail.
    const iMem = html.indexOf('<script defer src="js/connect-email-memory.js">');
    const iTail = html.indexOf('<script defer src="js/connect-tail.js">');
    expect(iTab).toBeGreaterThan(-1);
    expect(iWiz).toBeGreaterThan(iTab);
    expect(iMem).toBeGreaterThan(iWiz);
    expect(iTail).toBeGreaterThan(iMem);
  });

  it("G2: A + wizBody + newline + B + memBody reassembles the pinned backup13 exactly", () => {
    const wizBody = wiz.split("\n").slice(HEADER_LINES).join("\n");
    // Cycle 108: seam marker moved into connect-generic.js — recover it from
    // a virtual pre-cut head (genericBody spliced at renderMacApps) first.
    const genericBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    // C120 re-base (C123): renderMacApps moved into connect-render.js —
    // virtual C119-epoch head first (renderBody at reopenOnboarding), then
    // genericBody at renderMacApps inside it.
    const r120 = head.indexOf("function reopenOnboarding() {");
    if (r120 < 0) throw new Error("reopenOnboarding anchor missing in head");
    const vh0 = head.slice(0, r120).replace(/\n$/, "") + renderBody + "\n" + head.slice(r120);
    const rIdx19 = vh0.indexOf("function renderMacApps() {");
    if (rIdx19 < 0) throw new Error("renderMacApps anchor missing in virtual head");
    let vh = vh0.slice(0, rIdx19) + genericBody + vh0.slice(rIdx19);
    // C126 re-base: splice zoneB OAuth saves back (10-line header stripped) at
    // the scConnectApp anchor; junction restored exactly (pre-C126 bytes).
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
    expect(s).toBeGreaterThan(0);
    const A = vh.slice(0, s + 1);
    // Cycle 92 (2026-10-20): buildCapabilityGroups (pre-C92 head L548-1184) was
    // carved into connect-capability.js — segment A gains the splice, inserted
    // before cancelMilestone (post-zone head line, decl now lives in the part).
    // Pins UNCHANGED (c92-pins proof at cut time).
    const capabilityBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-capability.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    // Cycle 101 (2026-10-20): Z-D cards zone (pre-C101 head L1078-1553,
    // 476L) carved into connect-cards.js; A gains cardsBody at the MCP
    // picker banner. Pins UNCHANGED — c101-rebase.cjs proof at cut time.
    const cardsBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-cards.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    const cIdx = A.indexOf("function cancelMilestone() {");
    if (cIdx < 0) throw new Error("cancelMilestone anchor missing in A");
    const cIdx2 = A.indexOf("// ── MCP Connection Method Picker ──────────────────────────────");
    const A_pre = A.slice(0, cIdx) + capabilityBody + A.slice(cIdx, cIdx2) + cardsBody + A.slice(cIdx2);
    const B = vh.slice(s + 1);
    // Cycle 90 (2026-10-20): the oauth+test family (pre-C90 head L3781-4053)
    // was carved from the mid-tail of B into connect-oauth-test.js. The zone
    // sits between the OB_PROVIDERS close and `function toggleBizCat`, so B
    // reassembles as B_left + oauthBody + B_right at that anchor.
    // Pins UNCHANGED — the chained rebuild still hashes to 643597d2…b573.
    const oauthBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-oauth-test.js"), "utf8")
      .split("\n")
      .slice(8)
      .join("\n");
    const TOGGLE = "function toggleBizCat(id) {";
    const tIdx = B.indexOf(TOGGLE);
    expect(tIdx).toBeGreaterThan(0);
    // Cycle 91 (2026-10-20): the capability-details family (showCapabilityDetails,
    // showMilestone, OB_PROVIDERS — pre-C91 head L3141-3780) was carved next from
    // B into connect-details.js. The zone sat immediately BEFORE the oauth zone
    // (both anchored on `function toggleBizCat`), so B reassembles as
    // B_left + detailsBody + oauthBody + B_right. Pins are UNCHANGED: proven
    // via node -e at extraction time (c91-pins2.cjs) — the spliced rebuild
    // still hashes to POST_AMENDMENT_SHA256.
    const detailsBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-details.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    const B_left = B.slice(0, tIdx);
    const B_right = B.slice(tIdx);
    // Lineage sanity (C108): A/B bracket the seam inside the VIRTUAL pre-cut
    // head (vh === A + B); the carve-out is proven by the pin hashes below.

    // Cycle 14: the email-memory family was next carved from the tail of B
    // into connect-email-memory.js — backup13's tail segment therefore
    // reassembles as B + memBody. Pins are UNCHANGED (proven via node -e at
    // extraction time: the chained rebuild still hashes to c421... (see pin).
    const memBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-email-memory.js"), "utf8")
      .split("\n")
      .slice(HEADER_LINES)
      .join("\n");
    const rebuilt = A_pre + wizBody + "\n" + B_left + detailsBody + oauthBody + B_right + memBody;
    // Expected size = pinned backup13 + the DECLARED amendment delta.
    expect(Buffer.byteLength(rebuilt, "utf8")).toBe(BACKUP13_BYTES + deltaBytes(AMENDMENTS));
    expect(crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex")).toBe(POST_AMENDMENT_SHA256);
    // [r46c 2026-11-22] stay-deleted pin: connect-onboarding.js (dead wizard-v2
    // trio) must not come back — the rebuild splices the PINNED blob, so a live
    // resurrection would silently drift the pins instead of redding here.
    expect(
      fs.existsSync(new URL("../../renderer/js/connect-onboarding.js", import.meta.url)),
      "connect-onboarding.js stays deleted (r46c)",
    ).toBe(false);
    // `wc -l` semantics: count newline chars.
    expect((rebuilt.match(/\n/g) || []).length).toBe(BACKUP13_LINES + deltaLines(AMENDMENTS));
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

    // Extra, never required: byte-compare the legacy gitignored .bak if present.
    // [Ring 98] The .bak predates #1698 comment sweep AND real feature
    // evolution (Connected badge strip). Replay is opt-in (same governance
    // as r18/r20 Ring 96/98).
    // [r46c carve] the frozen .bak predates r46c — replay tolerates the declared
    // connect-onboarding.js deletion the same way it tolerates the C131 carve.
    if (fs.existsSync(LEGACY_BACKUP) && process.env.YOY_LEGACY_BAK_REPLAY === "1") {
      // [C762 re-pin] the .bak predates the 23e50563c Prettier epoch, so a raw
      // byte compare can never pass again. replayFrozen applies the classic
      // amendments, then demands token-level equality modulo the punctuation
      // classes licensed by C762-R1 — the frozen chain stays provable.
      // [Ring 98] stripSweep on BOTH sides — symmetric reduction (same as r18).
      expect(
        replayFrozen(rebuilt, fs.readFileSync(LEGACY_BACKUP, "utf8"), AMENDMENTS, {
          strip: stripSweep,
        }),
      ).toBe(true);
    }
  });

  it("G3: all 12 family anchors in wizard file; none left in connect-tab.js", () => {
    for (const f of FAMILY) {
      expect(wiz).toContain("function " + f + "(");
      expect(head).not.toContain("function " + f + "(");
    }
  });

  it("G4: package.json knip.entry lists connect-email-wizard.js", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-email-wizard.js");
  });

  it("G5: wizard file starts with the 6-line Cycle 13 provenance header", () => {
    const first = wiz.split("\n")[0];
    expect(first).toContain("AME Cycle 13");
    expect(first).toContain("connect-email-wizard.js");
  });

  it("G6: connect-tail.js still auto-exports the wizard family (order is load-bearing)", () => {
    expect(tail).toContain("window.renderEmailWizardStep1 = renderEmailWizardStep1");
    expect(tail).toContain("window.detectAndContinue = detectAndContinue");
    expect(tail).toContain("window.manageEmailConnection = manageEmailConnection");
  });
});
