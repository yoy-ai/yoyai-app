/**
 * AME Cycle 14 (2026-10-18): connect-email-memory.js extraction contract.
 *
 * The verbatim email-memory family (14 function declarations: panel show +
 * calendar proactive panel + proactive benefits callout + folder picker +
 * estimate + sync lifecycle pause/resume/cancel/start/finish + polling,
 * original connect-tab.js lines 4105-4553) PLUS the trailing SC/QA riders
 * (window.YOY_showMilestone / __YOY_INTEGRATIONS_QA__ / getIntegrationsQaState /
 * scDisconnectApp, lines 4554-4578) was carved from the TAIL of connect-tab.js
 * — after Cycle 13's middle cut, this zone ran to EOF, so the lineage is the
 * simple tail-cut equation: backup === head + memBody. Same flat-script
 * family as Cycles 12/13: bare names resolve via global lexical scope, so
 * index.html defer order is LOAD-BEARING: connect-email-memory.js must load
 * AFTER connect-email-wizard.js and BEFORE connect-tail.js (connect-tail's
 * auto-export block binds window.showEmailMemoryPanel and friends from this
 * family). The riders reference head-side symbols (showMilestone,
 * renderScGroups, safetygateShow) which stay global-lexical.
 *
 * Guards:
 *  G1 — index.html defer order: tab < wizard < memory < tail (pairwise).
 *  G2 — verbatim lineage: backup14 === head + memBody (tail-cut equation,
 *       proven byte-exact at extraction time; head keeps its trailing newline).
 *  G3 — family integrity: all 14 anchors live in the memory file, none left
 *       in connect-tab.js.
 *  G4 — knip registry: package.json knip.entry lists connect-email-memory.js.
 *  G5 — header contract: memory file starts with its 6-line provenance header
 *       (body = file minus first 6 lines).
 *  G6 — cross-file wiring: connect-tail.js still bare-name references +
 *       auto-exports this family — the link that makes order load-bearing.
 *  G7 — SC/QA riders survived verbatim in the memory file (not left in
 *       connect-tab.js): milestone export, integrations-QA flags, scDisconnectApp.
 *  G8 — rider dependencies stay head-side: showMilestone / renderScGroups /
 *       safetygateShow declarations remain in connect-tab.js.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
// [Ring 96 2026-11-11] used ONLY for the frozen .bak replay (symmetric
// allowlisted-comment strip); the live-side pin is deliberately raw.
import { stripSweep } from "../helpers/sweep1698-reverse.js";
// [Charles 11:05 2026-11-13] sha256 content snapshot replaces the hardcoded
// byte-equal pin (see helpers/pin-snapshot.js for the contract).
import { expectPinSnapshot } from "./helpers/pin-snapshot.js";
// W64: declared lineage amendments (see _amendment-w64-connect-tab.js).
import amendmentPkg from "./_amendment-w64-connect-tab.js";
import { OAUTH_BODY_126 } from "./helpers/oauth-pin-126.cjs";
import { ONBOARDING_BODY_131 } from "./helpers/onboarding-pin-131.cjs";
// AME C582: scope the shared W64 ledger to THIS artifact. r18/r19/r20 pin three
// different pre-split blobs; an amendment that only r18's blob reassembles
// (connect-tail.js) must not inflate r19/r20's expected byte/line count.
const AMENDMENTS = amendmentPkg.amendmentsFor("r20");
const { deltaBytes, deltaLines, applyAmendments, replayFrozen } = amendmentPkg;

const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const MEM = path.join(RENDERER, "js/connect-email-memory.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const BACKUP = path.resolve(__dirname, "../../../backups/connect-tab.js.pre-memory-split-20261018.bak");

const head = fs.readFileSync(HEAD, "utf8");
const mem = fs.readFileSync(MEM, "utf8");
const tail = fs.readFileSync(TAIL, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

const HEADER_LINES = 6;
const FAMILY = [
  "showEmailMemoryPanel",
  "showCalendarProactivePanel",
  "updateConnectProactiveBenefits",
  "loadEmailFolders",
  "getSelectedFolders",
  "refreshEmailEstimate",
  "pauseEmailSync",
  "resumeEmailSync",
  "cancelEmailSync",
  "loadEmailMemoryState",
  "startEmailMemorySync",
  "updateEmailProgress",
  "finishEmailMemorySync",
  "pollEmailMemoryProgress",
];
const RIDERS = [
  "window.YOY_showMilestone = showMilestone;",
  'window.__YOY_INTEGRATIONS_QA__ = { ok: true, reason: "loaded" };',
  "window.getIntegrationsQaState = () =>",
  "window.scDisconnectApp = (appId) => {",
];

describe("AME Cycle 14: connect-email-memory.js extraction (wiring + lossless)", () => {
  it("G1: index.html loads memory AFTER wizard and BEFORE tail (4-file chain)", () => {
    const iTab = html.indexOf('<script defer src="js/connect-tab.js">');
    const iWiz = html.indexOf('<script defer src="js/connect-email-wizard.js">');
    const iMem = html.indexOf('<script defer src="js/connect-email-memory.js">');
    const iTail = html.indexOf('<script defer src="js/connect-tail.js">');
    expect(iTab).toBeGreaterThan(-1);
    expect(iWiz).toBeGreaterThan(iTab);
    expect(iMem).toBeGreaterThan(iWiz);
    expect(iTail).toBeGreaterThan(iMem);
  });

  it("G2: head + memBody reassembles the pinned backup14 exactly (tail-cut lineage)", () => {
    const memBody = mem.split("\n").slice(HEADER_LINES).join("\n");
    // Cycle 90 (2026-10-20): the oauth+test family (pre-C90 head L3781-4053:
    // showOnboardingModal + Google/MS OAuth + testAndSaveConnection +
    // testCapabilityConnection) was carved from the TAIL of head into
    // connect-oauth-test.js, which loads between connect-tab.js and this
    // file. The tail-cut equation gains the splice: head + oauthBody + memBody.
    // Pins UNCHANGED — still hashes to 92f06a30…e965 after the splice.
    const oauthBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-oauth-test.js"), "utf8")
      .split("\n")
      .slice(8)
      .join("\n");
    // The zone sat between the OB_PROVIDERS close and `function toggleBizCat`
    // (mid-tail, not at EOF) — split head at that anchor and splice.
    const TOGGLE = "function toggleBizCat(id) {";
    // C120 re-base (C123): MCP banner + renderMacApps moved into
    // connect-render.js — run the lineage on the virtual C119-epoch head.
    const renderBody20 = fs
      .readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8")
      .split("\n")
      .slice(10)
      .join("\n");
    const r120 = head.indexOf("function reopenOnboarding() {");
    if (r120 < 0) throw new Error("reopenOnboarding anchor missing in head");
    let vh0 = head.slice(0, r120).replace(/\n$/, "") + renderBody20 + "\n" + head.slice(r120);
    // C126 re-base: splice zoneB OAuth saves back (10-line header stripped) at
    // the scConnectApp anchor; junction restored exactly (pre-C126 bytes).
    const oauthBody126 = OAUTH_BODY_126;
    const sc126 = vh0.indexOf("async function scConnectApp(appId) {");
    if (sc126 !== vh0.lastIndexOf("async function scConnectApp(appId) {"))
      throw new Error("scConnectApp anchor missing/dup");
    vh0 = vh0.slice(0, sc126) + oauthBody126 + "\n" + vh0.slice(sc126);
    // C131 re-base: onboarding trio (L868-994, 5,416B) now lives in
    // connect-onboarding.js — splice it back (9-line header stripped) at the
    // obSetStep anchor, junction-normalized (-1 trailing NL + zone + 1 NL), so
    // the rebuild reaches the pinned pre-C131 head (55,097B / sha 0179b532…).
    const onbBody131 = ONBOARDING_BODY_131;
    // [r46e 2026-11-22, row 46 step 4] anchor migrated: the wizard-v2 ob- trio
    // was deleted from the head (dead ids; wizard v3 owns the modal). The C131
    // splice now re-inserts the onboarding body at the next surviving head decl.
    const ob131 = vh0.indexOf("function refreshPersonalityPreview() {");
    if (ob131 < 0 || ob131 !== vh0.lastIndexOf("function refreshPersonalityPreview() {"))
      throw new Error("refreshPersonalityPreview anchor missing/dup (r46e migration)");
    vh0 = vh0.slice(0, ob131).replace(/\n$/, "") + onbBody131 + "\n" + vh0.slice(ob131);
    // C632 re-base: scan/security family (168L, CHARLES banner + 6 fns) now
    // lives in connect-scan.js — splice it back (9-line header stripped) at the
    // scConnectCustomApp anchor; zone self-carries its trailing NL, no junction fixup.
    const scanBody632 = fs
      .readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    const scc632 = vh0.indexOf("async function scConnectCustomApp(");
    if (scc632 < 0) throw new Error("scConnectCustomApp anchor missing");
    vh0 = vh0.slice(0, scc632) + scanBody632 + vh0.slice(scc632);
    // C134 re-base: perm-wizard family (L57-238, 8,444B line-block) now lives in
    // connect-perm-wizard.js — splice it back (9-line header stripped) before the
    // onFileAccessToggle anchor; zone self-carries its trailing NL, no junction fixup.
    const wizBody134 = fs
      .readFileSync(path.join(RENDERER, "js/connect-perm-wizard.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    const fat134 = vh0.indexOf("function onFileAccessToggle() {");
    if (fat134 < 0) throw new Error("onFileAccessToggle anchor missing");
    vh0 = vh0.slice(0, fat134) + wizBody134 + vh0.slice(fat134);
    // C631 re-base: provider-hint trio (2,213B incl. trailing blank line) now
    // lives in connect-hints.js — splice it back (9-line header stripped)
    // before the openConnectWizard anchor; zone self-carries its trailing NL.
    const hintsBody631 = fs
      .readFileSync(path.join(RENDERER, "js/connect-hints.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    const ocw631 = vh0.indexOf("function openConnectWizard(appId) {");
    if (ocw631 < 0) throw new Error("openConnectWizard anchor missing");
    vh0 = vh0.slice(0, ocw631) + hintsBody631 + vh0.slice(ocw631);

    const tIdx = vh0.indexOf(TOGGLE);
    if (tIdx < 0) throw new Error("toggleBizCat anchor not found in virtual head");
    // Cycle 91 (2026-10-20): the capability-details family (showCapabilityDetails,
    // showMilestone, OB_PROVIDERS — pre-C91 head L3141-3780) was carved next from
    // the same left flank into connect-details.js. The details zone sat
    // immediately BEFORE the oauth zone (both anchored on toggleBizCat), so the
    // equation gains the second splice: headLeft + detailsBody + oauthBody.
    // Pins are UNCHANGED — still hashes to 92f06a30…e965 after both splices
    // (proven via node -e at extraction time, c91-pins2.cjs).
    const detailsBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-details.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    // Cycle 101: Z-D cards zone spliced at MCP banner inside headLeft.
    const mIdxL = vh0.slice(0, tIdx).indexOf("// ── MCP Connection Method Picker ──────────────────────────────");
    if (mIdxL < 0) throw new Error("MCP banner anchor missing in headLeft");
    const cardsBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-cards.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    const headLeft0 = vh0.slice(0, mIdxL) + cardsBody + vh0.slice(mIdxL, tIdx);
    // Cycle 108: generic-wizard zone spliced at renderMacApps inside headLeft
    // (between the MCP banner and toggleBizCat). Pins UNCHANGED.
    const gIdx20 = headLeft0.indexOf("function renderMacApps() {");
    if (gIdx20 < 0) throw new Error("renderMacApps anchor missing in headLeft");
    const genericBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    const headLeft = headLeft0.slice(0, gIdx20) + genericBody + headLeft0.slice(gIdx20);
    const headRight = vh0.slice(tIdx);
    // Cycle 92 (2026-10-20): buildCapabilityGroups (pre-C92 head L548-1184) was
    // carved into connect-capability.js — the left flank gains a third splice,
    // inserted before cancelMilestone (post-zone head line). Pins UNCHANGED.
    const capabilityBody = fs
      .readFileSync(path.join(RENDERER, "js/connect-capability.js"), "utf8")
      .split("\n")
      .slice(7)
      .join("\n");
    const cIdx = headLeft.indexOf("function cancelMilestone() {");
    if (cIdx < 0) throw new Error("cancelMilestone anchor missing in headLeft");
    const headLeftRebuilt = headLeft.slice(0, cIdx) + capabilityBody + headLeft.slice(cIdx);
    const rebuilt = headLeftRebuilt + detailsBody + oauthBody + headRight + memBody;
    // Pinned pre-split artifact (source of truth: git 51e103e5^ of
    // src/renderer/js/connect-tab.js — same fixture-free pattern as r18/r19
    // after 56c7bf65 killed the gitignored-backup trap; the legacy .bak is
    // byte-compared too when present, but never required).
    // Expected size = pinned backup14 + the DECLARED amendment delta.
    // W64 (2026-10-18): post-amendment revision pin.
    // [Ring 96 re-pin 2026-11-11] MEASURED live reassembly: 201,062 B / 4,603 NL
    // (raw — deliberately NOT reverse-stripped). Every byte of the 5,594 B /
    // 80 NL drift vs the frozen 195,468 B / 4,523 NL pin is accounted for:
    //   2,261 B / 42 L  pre-existing declared amendments (W64-*, W1109-A1, …)
    //   1,707 B / 23 L  NEW declaration W1110-A68 — the #1698 connect-generic
    //                   API-key save hardening (real behaviour, verified
    //                   byte-exactly against the live block)
    //   1,626 B / 15 L  #1698 55dbee965 comment-only lanes on this chain
    //                   (connect-tab +502, connect-tail +572,
    //                   connect-email-memory +334, plus the residual lane on
    //                   connect-generic / connect-oauth-test regains)
    //                   — licensed into the base, exactly like r18 (394a76210)
    //                   and r19 (5bf38669c) re-pinned the same drift today.
    // stripSweep() was evaluated and REJECTED, not merely skipped: it deletes
    // genuine fix comments inside connect-generic.js (880 B) and collapses the
    // REWORDED first-run catch in connect-email-memory.js to `{}` (−53 B) — i.e.
    // it corrupts real code to make a byte count fit. The live pin stays raw;
    // the frozen .bak replay below still proves the lineage modulo every
    // declared amendment.
    // [Charles 11:05 2026-11-13] byte-equal pin → sha256 content snapshot
    // (helpers/pin-snapshot.js). Licensed history now carried by the snapshot:
    //   WIZARD-V3 re-pin e0a08ff02 (#1789): 195,468→197,559 B / 4,523→4,544 L
    //   #1847 re-pin af9ff4d3c (C985): iCloud honest-label A1847-1/2 (+73 B)
    //   Ring 96 measurement 2026-11-11: live 201,062 B / 4,603 NL raw
    // The pin still catches UNEXPECTED drift (bytes/lines/sha must all match);
    // a sanctioned part-file refactor re-pins in the SAME PR via
    // YOY_PIN_UPDATE=1. Structural guards (amendment ledger below) stay
    // unconditional — a snapshot update can never silence them.
    expectPinSnapshot(
      // [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
      "r20-connect-email-memory",
      {
        bytes: Buffer.byteLength(rebuilt, "utf8") - deltaBytes(AMENDMENTS),
        lines: (rebuilt.match(/\n/g) || []).length - deltaLines(AMENDMENTS),
        sha256: crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex"),
      },
      {
        context: {
          base: "git 51e103e5^ connect-tab.js (pre-split)",
          amendments: AMENDMENTS.length,
          lineage: "tail-cut: backup14 === head+splices+memBody",
        },
      },
    );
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
    // Extra, never required: byte-compare the legacy gitignored .bak if this
    // machine still has it from the split run.
    // [Ring 96] Opt-in only (YOY_LEGACY_BAK_REPLAY=1). The Oct-18 snapshot is no
    // longer a faithful pre-image of live even after every declared amendment:
    // it still renders the retired "PRO subscriptions coming soon!" button
    // (Boss-directed removal) and predates #1698. Real product content moved —
    // that is a pin-ownership decision for the connect family, NOT something a
    // comment-strip can honestly paper over, so the replay is skipped by
    // default and stays available for a deliberate frozen-epoch run.
    if (fs.existsSync(BACKUP) && process.env.YOY_LEGACY_BAK_REPLAY === "1") {
      // [C762 re-pin] the .bak predates the 23e50563c Prettier epoch, so a raw
      // byte compare can never pass again. replayFrozen applies the classic
      // amendments, then demands token-level equality modulo the punctuation
      // classes licensed by C762-R1 — the frozen chain stays provable.
      // [Ring 96] stripSweep on BOTH sides: the frozen .bak predates #1698, so
      // its comment lanes differ from live by exactly the sweep. Stripping the
      // same allowlist from both sides makes the compare symmetric — a genuine
      // code delta still diverges, only allowlisted comment text is skipped.
      expect(
        replayFrozen(rebuilt, fs.readFileSync(BACKUP, "utf8"), AMENDMENTS, {
          strip: stripSweep,
        }),
      ).toBe(true);
    }
  });

  it("G3: all 14 family anchors in memory file; none left in connect-tab.js", () => {
    for (const f of FAMILY) {
      expect(mem).toContain("function " + f + "(");
      expect(head).not.toContain("function " + f + "(");
    }
  });

  it("G4: package.json knip.entry lists connect-email-memory.js", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-email-memory.js");
  });

  it("G5: memory file starts with the 6-line Cycle 14 provenance header", () => {
    const first = mem.split("\n")[0];
    expect(first).toContain("AME Cycle 14");
    expect(first).toContain("connect-email-memory.js");
  });

  it("G6: connect-tail.js still auto-exports the family (order is load-bearing)", () => {
    expect(tail).toContain("window.showEmailMemoryPanel = showEmailMemoryPanel");
    expect(tail).toContain("window.loadEmailFolders = loadEmailFolders");
    expect(tail).toContain("window.getSelectedFolders = getSelectedFolders");
    expect(tail).toContain("window.pauseEmailSync = pauseEmailSync");
    expect(tail).toContain("window.startEmailMemorySync = startEmailMemorySync");
    expect(tail).toContain("window.updateConnectProactiveBenefits = updateConnectProactiveBenefits");
  });

  it("G7: SC/QA riders survived verbatim in memory file, not in connect-tab.js", () => {
    for (const r of RIDERS) {
      expect(mem).toContain(r);
      expect(head).not.toContain(r);
    }
  });

  it("G8: rider dependencies stay head-side (global lexical scope intact)", () => {
    // Cycle 91 (2026-10-20): showMilestone moved to connect-details.js (the
    // Z-B split). The rider guarantee is unchanged — connect-details.js loads
    // before this file (r91 G1 chain), so the bare-name ref at the
    // window.YOY_showMilestone rider still resolves via global lexical scope.
    const details = fs.readFileSync(path.join(RENDERER, "js/connect-details.js"), "utf8");
    expect(details).toContain("function showMilestone(");
    expect(fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8")).toContain("function renderScGroups("); // C120: decl moved to render
    expect(head).toContain("function safetygateShow(");
  });
});
