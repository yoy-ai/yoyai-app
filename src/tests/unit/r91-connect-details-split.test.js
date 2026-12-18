/**
 * AME Cycle 91 (2026-10-20): connect-details.js extraction contract.
 *
 * The capability-details family (2 fns: showCapabilityDetails, showMilestone;
 * top-level data: DETAILS + OB_PROVIDERS — zone L3141-3780 of the pre-C91
 * connect-tab.js, 640 lines / 29,211B, single external dep cancelMilestone)
 * was carved MID-TAIL (immediately BEFORE the C90 oauth zone, both anchored
 * on `function toggleBizCat`) into connect-details.js, a flat classic script
 * loaded right AFTER connect-oauth-test.js and BEFORE connect-email-wizard.js
 * (connect-email-memory.js L457 `window.YOY_showMilestone = showMilestone`
 * runs at top level → the part MUST be loaded by then).
 * Bare-name refs resolve via global lexical scope — defer order is
 * LOAD-BEARING. See r18/r19/r20/r90 for the earlier chain segments.
 *
 * Guards (blueprint c89-connect-tab-blueprint.md Z-B + C90 seven-guard
 * pattern — renderer side carries its own safety net):
 *  G1 — script tag uniqueness + exact 6-file chain order.
 *  G2 — byte round-trip: headLeft + detailsBody + headRight reassembles the
 *       pinned pre-cut (C90-epoch) connect-tab.js exactly (sha256 + bytes +
 *       newline count); post-cut geometry pinned (140,956B / 3,228 newlines).
 *  G3 — bare-identifier reconciliation: exact per-file counts for the family
 *       symbols AND the head-owned deps the part consumes (zero lost, zero new).
 *  G4 — dead declarations (_scScanMap/_scConnectedCfg) stay head-owned decls
 *       exactly once and are NEVER resurrected anywhere else.
 *  G5 — family consumer sites unchanged (tail auto-export riders + mem rider
 *       + head onclick Learn-More buttons).
 *  G6 — both files parse (node --check).
 *  G7 — package.json knip.entry lists connect-details.js; header provenance intact.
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
const PART = path.join(RENDERER, "js/connect-details.js");
const OAUTH = path.join(RENDERER, "js/connect-oauth-test.js");
const WIZ = path.join(RENDERER, "js/connect-email-wizard.js");
const MEM = path.join(RENDERER, "js/connect-email-memory.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const head = stripSweep(fs.readFileSync(HEAD, "utf8"));
const renderSrc = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8"));
// [r46c 2026-11-22] connect-onboarding.js deleted (dead wizard-v2 trio) — the
// zone body is pinned verbatim in helpers/onboarding-pin-131.cjs (blob 32c1cfd9f).
const onboardingSrc = stripSweep(ONBOARDING_BODY_131);
const part = fs.readFileSync(PART, "utf8");
const oauth = stripSweep(fs.readFileSync(OAUTH, "utf8"));
const wiz = stripSweep(fs.readFileSync(WIZ, "utf8"));
const mem = stripSweep(fs.readFileSync(MEM, "utf8"));
const tail = stripSweep(fs.readFileSync(TAIL, "utf8"));
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

// Part file = 7-line provenance header + verbatim zone body (C90 used 8 —
// the details header is one line shorter; measured at extraction time).
const HEADER_LINES = 7;

// --- Pinned pre-cut artifact (source of truth: git 9bd2e31c^, i.e. the file
// as C90 left it — fixture-free pattern per r18/r19/r20/r90)
// Hugo debt L437 re-pin (2026-11-20): showCapabilityDetails longfn split hoisted
// the 400-line DETAILS data block (verbatim, zero byte delta, same file) above
// the function; reassembly order changes -> new total sha, bytes/lines UNCHANGED.
// r46e re-pin (2026-11-22): wizard-v2 ob- trio (obSetStep/obToggleKeyVisibility/
// selectObProvider, −1,337B/−38L) deleted from the head — the rebuilt pre-cut
// artifact is the prior pin minus that sanctioned deletion. was
// ede3e8b35aaf8d67da564ce199e19e77f12518132e67daade55784dba1f1fd28 (r46b re-pin)
const PRE_CUT_SHA256 = "ac6064b8b2f39d8307ee026574419cee9246225f2d8eb3907f17b1607e9e399f"; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// THIS lineage total: -259 B / -1 line. HEAD_BYTES was re-based to 26887 at
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// 19 sites differ). Totals re-pinned to measured reassembly.
// Re-base 2026-11-11 (ring90 Hugo): measured reassembly, two attributed deltas
// (+872B / +5 lines total) — no pin loosened, no content reversed:
//   +1489B  connect-generic.js — generic-wizard error handling ({success:false}
//           restore + retry UI + connId escaping), shipped inside #1698.
//   -617B   connect-details.js provider-lineup churn (c235bb184, Boss directive
//           "Gemini main, global-trust-first") — Llama card add/remove cancelled,
//           net -617B / -18 lines vs the W1109-A1 pin epoch.
// Rule kept: pins stay byte-exact (any future drift still fails loudly).
// [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
const PRE_CUT_BYTES = 163851; // r46e re-pin (2026-11-22): −1,337B ob- trio; was 164684 (r46b)
const PRE_CUT_LINES = 3836; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): −38L ob- trio; was 3868 (r46b)

// --- Pinned post-cut geometry (C91 epoch) ---
// C92 epoch: Z-C capability cut carved 21,187B more out of head — rebased.
const HEAD_BYTES = 26278; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): −1,337B ob- trio (sweep-stripped head); was 27111
const HEAD_LINES = 695; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): −38L ob- trio (sweep-stripped head); was 727
const PART_BYTES = 29590; // #1847 re-pin (af9ff4d3c, C985): +40B iCloud honest-label line in live part; was 29550 W1109-A1
const PART_LINES = 634; // newline count (wc -l): 7 header + 645 zone + trailing LF — W1109-A1 (+5)

const TOGGLE = "function toggleBizCat(id) {";

function rebuildPreCut() {
  const detailsBody = part.split("\n").slice(HEADER_LINES).join("\n");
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
  // obSetStep anchor, junction-normalized (-1 trailing NL + zone + 1 NL), so
  // the rebuild reaches the pinned pre-C131 head (55,097B / sha 0179b532…).
  const onbBody131 = stripSweep(ONBOARDING_BODY_131);
  // [r46e 2026-11-22] the wizard-v2 ob- trio (obSetStep/obToggleKeyVisibility/
  // selectObProvider, −1,337B/−38L) was deleted from the head — the trio was
  // inserted immediately before obSetStep, so the surviving junction anchor is
  // the next function (refreshPersonalityPreview). Same insertion point, same
  // junction normalization; the rebuilt artifact is now the pin MINUS the
  // sanctioned trio deletion (re-pinned below).
  const ob131 = vh119.indexOf("function refreshPersonalityPreview() {");
  if (ob131 < 0 || ob131 !== vh119.lastIndexOf("function refreshPersonalityPreview() {"))
    throw new Error("refreshPersonalityPreview anchor missing/dup");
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
  // Cycle 101: Z-D cards zone carved into connect-cards.js; splice at the
  // MCP picker banner between the capability splice point and toggleBizCat.
  const mIdx = vh119.indexOf("// ── MCP Connection Method Picker ──────────────────────────────");
  if (mIdx < 0 || mIdx < cIdx || mIdx > t) throw new Error("MCP banner anchor missing/misplaced (c<mp<t)");
  const cardsBody = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-cards.js"), "utf8"))
    .split("\n")
    .slice(7)
    .join("\n");
  // Cycle 108: generic-wizard zone spliced at renderMacApps (between the MCP
  // banner and toggleBizCat). Pins UNCHANGED — c108-rebase.cjs proof.
  const gIdx = vh119.indexOf("function renderMacApps() {");
  if (gIdx < 0 || gIdx < mIdx || gIdx > t) throw new Error("renderMacApps anchor missing/misplaced (mp<g<t)");
  const genericBody = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8").split("\n").slice(7).join("\n"),
  );
  return {
    detailsBody,
    rebuilt:
      vh119.slice(0, cIdx) +
      capabilityBody +
      vh119.slice(cIdx, mIdx) +
      cardsBody +
      vh119.slice(mIdx, gIdx) +
      genericBody +
      vh119.slice(gIdx, t) +
      detailsBody +
      vh119.slice(t),
  };
}

describe("AME Cycle 91: connect-details.js extraction (wiring + lossless)", () => {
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

  it("G2: headLeft + detailsBody + headRight reassembles the pinned pre-cut file exactly", () => {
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

  it("G3: bare-identifier reconciliation — family symbols + head-owned deps, exact counts", () => {
    // family symbols: [name, head, part, wiz, mem, tail] — part count includes
    // the 7-line provenance header mention + the declaration (+ intra-zone refs).
    const FAM = [
      // C101 rescue: Z-D cards cut moved both head mentions (two template
      // onclick riders inside the cards zone) into connect-cards.js — 2→0.
      ["showCapabilityDetails", 0, 2, 0, 0, 1],
      ["showMilestone", 0, 2, 0, 1, 1],
      ["OB_PROVIDERS", 1, 2, 0, 0, 0], // C131: three head refs moved into connect-onboarding.js
    ];
    for (const [n, h, p, w, m, t] of FAM) {
      expect(wordCount(head, n), n + " head").toBe(h);
      expect(wordCount(part, n), n + " part").toBe(p);
      expect(wordCount(wiz, n), n + " wiz").toBe(w);
      expect(wordCount(mem, n), n + " mem").toBe(m);
      expect(wordCount(tail, n), n + " tail").toBe(t);
    }
    // the part owns each function declaration exactly once (6-space fossil indent)
    for (const n of ["showCapabilityDetails", "showMilestone"]) {
      expect(
        part.split("\n").filter((l) => new RegExp("^ {2,8}(?:async )?function " + n + "\\(").test(l)).length,
        n + " declaration count in part",
      ).toBe(1);
      expect(
        head.split("\n").filter((l) => new RegExp("^ {6}(?:async )?function " + n + "\\(").test(l)).length,
        n + " must not be declared in head anymore",
      ).toBe(0);
    }
    // [r46b re-pin 2026-11-22] renderObProviderGrid deleted (dead wizard-v2
    // renderer) — connect-render.js no longer consumes OB_PROVIDERS.
    expect(wordCount(renderSrc, "OB_PROVIDERS"), "render mention (deleted r46b)").toBe(0);
    // C131 relocation: the onboarding trio consumed OB_PROVIDERS ×3 — those refs
    // now live exactly in connect-onboarding.js (C132 re-base pin).
    expect(wordCount(onboardingSrc, "OB_PROVIDERS"), "onboarding refs (moved C131)").toBe(3);
    // the part owns the OB_PROVIDERS + DETAILS data declarations exactly once
    expect(part.split("\n").filter((l) => l === "      const OB_PROVIDERS = [").length).toBe(1);
    expect(head.split("\n").filter((l) => l === "      const OB_PROVIDERS = [").length).toBe(0);
    // head-owned symbols the part consumes via global lexical scope —
    // the part must reference them, the head must still own them.
    expect(wordCount(part, "showToast"), "part consumes showToast ×3").toBe(3);
    expect(wordCount(part, "cancelMilestone"), "part consumes cancelMilestone ×2").toBe(2);
    expect(head).toContain("function cancelMilestone(");
  });

  it("G4: dead declarations stay head-owned, never resurrected", () => {
    for (const n of ["_scScanMap", "_scConnectedCfg"]) {
      expect(wordCount(head, n), n + " lives exactly once in head (the decl)").toBe(1);
      expect(wordCount(part, n), n + " must not appear in part").toBe(0);
      expect(wordCount(oauth, n), n + " must not appear in oauth").toBe(0);
      expect(wordCount(wiz, n), n + " must not appear in wiz").toBe(0);
      expect(wordCount(mem, n), n + " must not appear in mem").toBe(0);
      expect(wordCount(tail, n), n + " must not appear in tail").toBe(0);
    }
    expect(head).toContain("const _scScanMap = {};");
    expect(head).toContain("const _scConnectedCfg = {};");
  });

  it("G5: family consumer sites unchanged (tail riders + mem rider + head onclick)", () => {
    expect(tail).toContain("window.showCapabilityDetails = showCapabilityDetails;");
    expect(tail).toContain("window.showMilestone = showMilestone;");
    // mem rider: the top-level `window.YOY_showMilestone = showMilestone;`
    // executes when connect-email-memory.js loads — the part must already be
    // loaded (hence the G1 chain order above).
    expect(mem).toContain("window.YOY_showMilestone = showMilestone;");
    // head onclick riders build HTML that calls the part at runtime
    // (template-literal quotes, not the escaped \" form)
    // C101 rescue: both onclick riders moved with the cards zone.
    expect((head.match(/onclick="showCapabilityDetails\(/g) || []).length).toBe(0);
    // obConnectKey flow still consumes OB_PROVIDERS from head bodies (×4 head refs + 1 in render (C120)
    // pinned by FAM table above: sort ×1, find ×3, map ×1)
    expect(head).toContain("OB_PROVIDERS.sort((a, b) => {");
  });

  it("G6: both files parse (node --check)", () => {
    const ROOT = path.resolve(__dirname, "../../..");
    execFileSync("node", ["--check", HEAD], { timeout: 120000, cwd: ROOT, stdio: "pipe" });
    execFileSync("node", ["--check", PART], { timeout: 120000, cwd: ROOT, stdio: "pipe" });
  });

  it("G7: package.json knip.entry lists connect-details.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-details.js");
    expect(part.split("\n")[0]).toContain("AME Cycle 91");
    expect(part.split("\n")[0]).toContain("connect-details.js");
    expect(part).toContain("MUST load AFTER");
  });
});
