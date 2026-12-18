/**
 * AME Cycle 101 (2026-10-20): connect-cards.js extraction contract.
 *
 * The Z-D card family (renderBizAppRow + renderBizCategories + EMAIL_PROVIDERS
 * + CAL_PROVIDERS + SC_GROUPS consts + renderCalendarWizardStep1/2 +
 * renderCapabilityCard — zone L1078-1553 of the pre-C101 connect-tab.js,
 * 476 lines / 24,420B, proven zero-load-time-hazard by c101-recon.cjs: every
 * head consumer is call-time inside function bodies; the zone itself only
 * touches head symbols (connectState/_macScanMap/showCapabilityDetails/
 * closeConnectWizard/connectWizardProvider) inside its own function bodies)
 * was carved into connect-cards.js, a flat classic script loaded right after
 * connect-tab.js and BEFORE connect-capability.js. Consumers: head functions
 * (renderMacApps/renderResolvedIntegrationRegistry/etc), oauth-test
 * (renderBizCategories call-time), html onclick strings
 * (renderCalendarWizardStep1/2 — resolved at click time, after all defer
 * scripts have run) and the connect-tail.js auto-export riders.
 * See r18/r19/r20/r90/r91/r92 for earlier chain segments (their rebuilds
 * gained the cardsBody splice at the MCP banner anchor).
 *
 * Guards (C90+ seven-guard pattern — renderer side carries its safety net):
 *  G1 — script tag uniqueness + exact 8-file chain order.
 *  G2 — byte round-trip: headLeft + cardsBody + headRight reassembles the
 *       pinned pre-cut (C100-epoch, git 7c1f584d) connect-tab.js exactly
 *       (sha256 + bytes + newline count); post-cut geometry pinned
 *       (95,349B / 2,115 newlines); part body pinned to the recon zone sha.
 *  G3 — bare-identifier reconciliation: family symbols exact counts across
 *       the whole 8-file chain (zero lost, zero new); every family function
 *       declared exactly once in the part, never in head.
 *  G4 — dead declarations (_scScanMap/_scConnectedCfg) stay head-owned decls
 *       exactly once and are NEVER resurrected anywhere in the chain.
 *  G5 — consumer sites unchanged: html onclick wiring for the calendar
 *       wizards survives inside the part; head call-time callers intact;
 *       tail auto-export riders intact.
 *  G6 — both files parse (node --check).
 *  G7 — package.json knip.entry lists connect-cards.js; header provenance intact.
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
const CARDS = path.join(RENDERER, "js/connect-cards.js");
const CAPABILITY = path.join(RENDERER, "js/connect-capability.js");
const OAUTH = path.join(RENDERER, "js/connect-oauth-test.js");
const DETAILS = path.join(RENDERER, "js/connect-details.js");
const WIZ = path.join(RENDERER, "js/connect-email-wizard.js");
const MEM = path.join(RENDERER, "js/connect-email-memory.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const head = stripSweep(fs.readFileSync(HEAD, "utf8"));
const render = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8"));
const cards = stripSweep(fs.readFileSync(CARDS, "utf8"));
const capability = stripSweep(fs.readFileSync(CAPABILITY, "utf8"));
const oauth = stripSweep(fs.readFileSync(OAUTH, "utf8"));
const details = stripSweep(fs.readFileSync(DETAILS, "utf8"));
const wiz = stripSweep(fs.readFileSync(WIZ, "utf8"));
const mem = stripSweep(fs.readFileSync(MEM, "utf8"));
const tail = stripSweep(fs.readFileSync(TAIL, "utf8"));
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

// Part file = 7-line provenance header + verbatim zone body (measured at
// extraction time — C90 used 8, C91/C92 used 7: measure, never assume).
const HEADER_LINES = 7;

// --- Pinned pre-cut artifact (source of truth: git 7c1f584d, i.e. the file
// as C100 left it — fixture-free pattern per r18/r19/r20/r90/r91/r92)
// P0 re-anchor 2026-11-09: dead "Upgrade to PRO" toast-only button removed per Boss
// directive (no fake purchase paths at launch). Measured, not assumed (32596f4dc precedent).
const PRE_CUT_SHA256 = "848c184b48c191667727cb99b09ae0cedeba8114fb6bd4253b08a4dad70b6067"; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46b re-pin (2026-11-22, row 46 step 2): renderObProviderGrid deleted from connect-render (dead v2 ob- renderer) -978B/-16L. was ed150dfc (#4212 db6efdd32 beat 1313; was e12c8754)
// Re-base 2026-11-11 (ring90 Hugo): measured reassembly, one attributed delta
// (+1489B / +23 lines) — no pin loosened, no content reversed:
//   +1489B  connect-generic.js — generic-wizard error handling ({success:false}
//           restores conn state, renders retry UI, escapes connId); shipped in
//           #1698's conflict resolution but it is product code, not sweep noise,
//           so the pin moves to it instead of a seam hiding it.
// Rule kept: pins stay byte-exact — any further drift still fails loudly.
// [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
const PRE_CUT_BYTES = 113840; // r46e re-pin (2026-11-22): wizard-v2 ob- trio deleted from head -1337B. was 114673 // r46b re-pin (2026-11-22): renderObProviderGrid deleted -978B. was 115651 (#4212 db6efdd32; was 115581)
const PRE_CUT_LINES = 2513; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): -38L (ob- trio). was 2545 // r46b re-pin (2026-11-22): -16L. was 2561 (#4212 db6efdd32; was 2558)

// --- Pinned post-cut geometry (C101 epoch) ---
const HEAD_BYTES = 26278; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): wizard-v2 ob- trio deleted from swept head -1337B/-38L. was 27111 // #4212 reformat re-pin (db6efdd32, beat 1313): head +70B/+3L catch-reflow; parts byte-identical; was 27041
const HEAD_LINES = 695; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): -38L. was 727 // #4212 reformat re-pin (db6efdd32, beat 1313): head +70B/+3L catch-reflow; parts byte-identical; was 724
const PART_BYTES = 24572; // P0 re-anchor (dead button block removed)
const PART_LINES = 482; // newline count (wc -l): 7 header + 476 zone, trailing LF incl.

// --- Pinned zone body sha (measured by c101-recon.cjs BEFORE the cut) ---
const ZONE_SHA256 = "740f0c6fb9552f89f66f458e7d3e5eb6dd9a09adcb1783aecf79bca2aac6bda7"; // P0 re-anchor

// The zone sat immediately BEFORE the MCP picker banner; post-cut the banner
// is the first head line after the excision, so it is the splice anchor.
const END_ANCHOR = "// ── MCP Connection Method Picker ──────────────────────────────";

function rebuildPreCut() {
  const cardsBody = cards.split("\n").slice(HEADER_LINES).join("\n");
  // C120 re-base: MCP banner + renderMacApps now in connect-render.js
  const renderBody = render.split("\n").slice(10).join("\n");
  const r = head.indexOf("function reopenOnboarding() {");
  if (r < 0) throw new Error("reopenOnboarding anchor missing in head");
  // C120 junction: the cut left +1 \n before the zone and dropped 1 after
  // (byte-neutral) — normalize both sides to reassemble the pin exactly.
  let headPlusRender = head.slice(0, r).replace(/\n$/, "") + renderBody + "\n" + head.slice(r);
  // C126 re-base: splice zoneB OAuth saves back (10-line header stripped) at the
  // after-zone anchor; junction restored exactly (A + zone + B).
  const oauthBody126 = stripSweep(OAUTH_BODY_126);
  const sc126 = headPlusRender.indexOf("async function scConnectApp(appId) {");
  if (sc126 !== headPlusRender.lastIndexOf("async function scConnectApp(appId) {"))
    throw new Error("scConnectApp anchor missing/dup");
  headPlusRender = headPlusRender.slice(0, sc126) + oauthBody126 + "\n" + headPlusRender.slice(sc126);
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
  const ob131 = headPlusRender.indexOf("function refreshPersonalityPreview() {");
  if (ob131 < 0 || ob131 !== headPlusRender.lastIndexOf("function refreshPersonalityPreview() {"))
    throw new Error("refreshPersonalityPreview anchor missing/dup (r46e migration)");
  headPlusRender = headPlusRender.slice(0, ob131).replace(/\n$/, "") + onbBody131 + "\n" + headPlusRender.slice(ob131);
  // C632 re-base: scan/security family (168L, CHARLES banner + 6 fns) now
  // lives in connect-scan.js — splice it back (9-line header stripped) at the
  // scConnectCustomApp anchor; zone self-carries its trailing NL, no junction fixup.
  const scanBody632 = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8").split("\n").slice(9).join("\n"),
  );
  const scc632 = headPlusRender.indexOf("async function scConnectCustomApp(");
  if (scc632 < 0) throw new Error("scConnectCustomApp anchor missing");
  headPlusRender = headPlusRender.slice(0, scc632) + scanBody632 + headPlusRender.slice(scc632);
  // C134 re-base: perm-wizard family (L57-238, 8,444B line-block) now lives in
  // connect-perm-wizard.js — splice it back (9-line header stripped) before the
  // onFileAccessToggle anchor; zone self-carries its trailing NL, no junction fixup.
  const wizBody134 = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-perm-wizard.js"), "utf8").split("\n").slice(9).join("\n"),
  );
  const fat134 = headPlusRender.indexOf("function onFileAccessToggle() {");
  if (fat134 < 0) throw new Error("onFileAccessToggle anchor missing");
  headPlusRender = headPlusRender.slice(0, fat134) + wizBody134 + headPlusRender.slice(fat134);
  // C631 re-base: provider-hint trio (2,213B incl. trailing blank line) now
  // lives in connect-hints.js — splice it back (9-line header stripped)
  // before the openConnectWizard anchor; zone self-carries its trailing NL.
  const hintsBody631 = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-hints.js"), "utf8").split("\n").slice(9).join("\n"),
  );
  const ocw631 = headPlusRender.indexOf("function openConnectWizard(appId) {");
  if (ocw631 < 0) throw new Error("openConnectWizard anchor missing");
  headPlusRender = headPlusRender.slice(0, ocw631) + hintsBody631 + headPlusRender.slice(ocw631);

  const m = headPlusRender.indexOf(END_ANCHOR);
  if (m < 0) throw new Error("MCP banner anchor missing in head");
  // Cycle 108: the generic-wizard family (6 fns, pre-C108 head L1270-1586,
  // 317L/16,372B) was carved into connect-generic.js AFTER this cycle. The
  // zone sat between the MCP banner and renderMacApps — splice genericBody
  // there so the rebuild still hashes to the PRE_CUT pins. Pins UNCHANGED.
  const g = headPlusRender.indexOf("function renderMacApps() {");
  if (g < 0 || g < m) throw new Error("renderMacApps anchor missing before MCP banner zone");
  const genericBody = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8").split("\n").slice(7).join("\n"),
  );
  return {
    cardsBody,
    rebuilt:
      headPlusRender.slice(0, m) + cardsBody + headPlusRender.slice(m, g) + genericBody + headPlusRender.slice(g),
  };
}

describe("AME Cycle 101: connect-cards.js extraction (wiring + lossless)", () => {
  it("G1: exactly one tag each, chain order tab→cards→capability→oauth→details→wizard→memory→tail", () => {
    const chain = [
      "js/connect-tab.js",
      "js/connect-cards.js",
      "js/connect-generic.js", // Cycle 108: generic-wizard family (cards -> generic -> capability)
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

  it("G2: headLeft + cardsBody + headRight reassembles the pinned pre-cut file exactly", () => {
    const { rebuilt, cardsBody } = rebuildPreCut();
    expect(Buffer.byteLength(rebuilt, "utf8")).toBe(PRE_CUT_BYTES);
    expect(crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex")).toBe(PRE_CUT_SHA256);
    expect((rebuilt.match(/\n/g) || []).length).toBe(PRE_CUT_LINES);
    // Post-cut geometry is pinned too — an accidental re-edit of either side
    // shifts bytes before the lineage pins above can notice.
    expect(Buffer.byteLength(head, "utf8")).toBe(HEAD_BYTES);
    expect((head.match(/\n/g) || []).length).toBe(HEAD_LINES);
    expect(Buffer.byteLength(cards, "utf8")).toBe(PART_BYTES);
    expect((cards.match(/\n/g) || []).length).toBe(PART_LINES);
    // The part body is pinned to the zone sha measured at recon time — the
    // round-trip above proves reassembly, this pin proves body immutability
    // even if BOTH sides were edited consistently.
    expect(crypto.createHash("sha256").update(cardsBody, "utf8").digest("hex")).toBe(ZONE_SHA256);
  });

  it("G3: bare-identifier reconciliation — family symbol exact counts across all 8 files", () => {
    // [head, part(cards), capability, oauth, details, wiz, mem, tail]
    expect(wordCount(head, "renderBizAppRow"), "head caller (search-result L544, outside zoneA)").toBe(1);
    expect(wordCount(render, "renderBizAppRow"), "render zero (L544 caller stayed head-side)").toBe(0);
    expect(wordCount(cards, "renderBizAppRow"), "part header mention + decl + self-call").toBe(3);
    expect(wordCount(oauth, "renderBizAppRow"), "oauth zero").toBe(0);
    expect(wordCount(tail, "renderBizAppRow"), "tail auto-export rider").toBe(1);

    // C108: two head callers (inside renderGenericWizardAPI) moved with the
    // generic-wizard zone into connect-generic.js — head 5→3.
    expect(wordCount(head, "renderBizCategories"), "head callers (reduced by C120)").toBe(3); // C120: may need recount
    expect(wordCount(cards, "renderBizCategories"), "part decl + header mention").toBe(2);
    expect(wordCount(oauth, "renderBizCategories"), "oauth call-time consumer").toBe(1);
    expect(wordCount(tail, "renderBizCategories"), "tail rider").toBe(1);

    expect(wordCount(head, "EMAIL_PROVIDERS"), "head zero after cut").toBe(0);
    expect(wordCount(cards, "EMAIL_PROVIDERS"), "part decl").toBe(1);
    expect(wordCount(head, "CAL_PROVIDERS"), "head zero after cut").toBe(0);
    expect(wordCount(cards, "CAL_PROVIDERS"), "part decl + 2 uses").toBe(3);
    expect(wordCount(head, "SC_GROUPS"), "head zero after C120 render cut").toBe(0);
    expect(wordCount(render, "SC_GROUPS"), "render caller (renderScGroups loop, moved C120)").toBe(1);
    expect(wordCount(cards, "SC_GROUPS"), "part decl + header mention").toBe(2);

    expect(wordCount(head, "renderCalendarWizardStep1"), "head callers (moved to connect-scan.js by C632)").toBe(0); // C120: may need recount
    expect(wordCount(cards, "renderCalendarWizardStep1"), "part decl + onclick + header").toBe(3);
    expect(wordCount(tail, "renderCalendarWizardStep1"), "tail rider").toBe(1);
    expect(wordCount(head, "renderCalendarWizardStep2"), "head zero (html onclick only)").toBe(0);
    expect(wordCount(cards, "renderCalendarWizardStep2"), "part decl + onclick string").toBe(2);
    expect(wordCount(tail, "renderCalendarWizardStep2"), "tail rider").toBe(1);

    expect(wordCount(head, "renderCapabilityCard"), "head zero after C120 render cut").toBe(0);
    expect(wordCount(render, "renderCapabilityCard"), "render callers (moved C120)").toBe(2);
    expect(wordCount(cards, "renderCapabilityCard"), "part decl + header mention").toBe(2);
    expect(wordCount(tail, "renderCapabilityCard"), "tail rider").toBe(1);

    // every family function is declared in the part exactly once (6-space
    // fossil indent) and never re-declared in head.
    for (const fn of [
      "renderBizAppRow",
      "renderBizCategories",
      "renderCalendarWizardStep1",
      "renderCalendarWizardStep2",
      "renderCapabilityCard",
    ]) {
      expect(
        cards.split("\n").filter((l) => new RegExp("^ {6}function " + fn + "\\(").test(l)).length,
        fn + " declaration count in part",
      ).toBe(1);
      expect(
        head.split("\n").filter((l) => new RegExp("^ {2,8}function " + fn + "\\(").test(l)).length,
        fn + " must not be declared in head anymore",
      ).toBe(0);
    }
    for (const c of ["EMAIL_PROVIDERS", "CAL_PROVIDERS", "SC_GROUPS"]) {
      expect(
        cards.split("\n").filter((l) => l.startsWith("      const " + c + " =")).length,
        c + " decl count in part",
      ).toBe(1);
      expect(
        head.split("\n").filter((l) => l.includes("const " + c + " =")).length,
        c + " must not be declared in head anymore",
      ).toBe(0);
    }
  });

  it("G4: dead declarations stay head-owned, never resurrected", () => {
    const files = { head, cards, capability, oauth, details, wiz, mem, tail };
    for (const [name, text] of Object.entries(files)) {
      expect(
        text.split("\n").filter((l) => /^const _sc(ScanMap|ConnectedCfg) = \{\};/.test(l)).length,
        name + " dead-decl count",
      ).toBe(name === "head" ? 2 : 0);
    }
  });

  it("G5: consumer sites unchanged — onclick wiring inside part, head callers + tail riders intact", () => {
    // html onclick wiring survives verbatim inside the part body
    expect(cards).toContain('"<button onclick=\\"renderCalendarWizardStep2(\'"');
    expect(cards).toContain('<button onclick="renderCalendarWizardStep1()"');
    // head call-time consumers still present (post-zone head)
    expect(head).toContain('hits.map((app) => renderBizAppRow(app)).join("")'); // L544 stays head-side
    expect(render).toContain('.map((group) => renderCapabilityCard(group, "essential"))');
    expect(render).toContain('.map((group) => renderCapabilityCard(group, "business"))');
    expect(render).toContain("for (const group of SC_GROUPS) {");
    // tail auto-export riders still present
    expect(tail).toContain("window.renderBizAppRow");
    expect(tail).toContain("window.renderBizCategories");
    expect(tail).toContain("window.renderCapabilityCard");
    expect(tail).toContain("window.renderCalendarWizardStep1");
    expect(tail).toContain("window.renderCalendarWizardStep2");
  });

  it("G6: both files parse (node --check)", () => {
    for (const f of [HEAD, CARDS]) {
      expect(() => execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" }), f).not.toThrow();
    }
  });

  it("G7: package.json knip.entry lists connect-cards.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-cards.js");
    const hdr = cards.split("\n").slice(0, HEADER_LINES).join("\n");
    expect(hdr).toContain("AME Cycle 101");
    expect(hdr).toContain("connect-cards.js");
    expect(hdr).toContain("connect-tab.js");
    expect(cards.split("\n")[HEADER_LINES]).toBe("      function renderBizAppRow(app) {");
  });
});
