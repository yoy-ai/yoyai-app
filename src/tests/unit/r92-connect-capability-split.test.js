/**
 * AME Cycle 92 (2026-10-20): connect-capability.js extraction contract.
 *
 * The buildCapabilityGroups single function (zone L548-1184 of the pre-C92
 * connect-tab.js, 637 lines / 21,187B — a pure (items) => {essential,business}
 * data builder with ZERO closure deps, proven by bare-identifier census at
 * recon time) was carved into connect-capability.js, a flat classic script
 * loaded right AFTER connect-tab.js and BEFORE connect-oauth-test.js.
 * Its only runtime caller (renderResolvedIntegrationRegistry, head-owned)
 * fires after load; the window auto-export rider lives in connect-tail.js
 * (loads last) — so defer order is LOAD-BEARING either way. See
 * r18/r19/r20/r90/r91 for the earlier chain segments (their rebuilds gained
 * the capabilityBody splice before the cancelMilestone anchor).
 *
 * Guards (C90/C91 seven-guard pattern — renderer side carries its safety net):
 *  G1 — script tag uniqueness + exact 7-file chain order.
 *  G2 — byte round-trip: headLeft + capabilityBody + headRight reassembles the
 *       pinned pre-cut (C91-epoch) connect-tab.js exactly (sha256 + bytes +
 *       newline count); post-cut geometry pinned (119,769B / 2,591 newlines);
 *       part body additionally pinned to the zone sha measured at recon time.
 *  G3 — bare-identifier reconciliation: buildCapabilityGroups exact counts
 *       across the whole 7-file chain (zero lost, zero new); declaration lives
 *       in the part exactly once and never in head.
 *  G4 — dead declarations (_scScanMap/_scConnectedCfg) stay head-owned decls
 *       exactly once and are NEVER resurrected anywhere in the chain.
 *  G5 — family consumer sites unchanged (tail auto-export rider + head caller
 *       inside renderResolvedIntegrationRegistry).
 *  G6 — both files parse (node --check).
 *  G7 — package.json knip.entry lists connect-capability.js; header provenance intact.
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
const PART = path.join(RENDERER, "js/connect-capability.js");
const OAUTH = path.join(RENDERER, "js/connect-oauth-test.js");
const DETAILS = path.join(RENDERER, "js/connect-details.js");
const WIZ = path.join(RENDERER, "js/connect-email-wizard.js");
const MEM = path.join(RENDERER, "js/connect-email-memory.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const head = stripSweep(fs.readFileSync(HEAD, "utf8"));
const renderSrc = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8"));
const part = fs.readFileSync(PART, "utf8");
const oauth = stripSweep(fs.readFileSync(OAUTH, "utf8"));
const details = stripSweep(fs.readFileSync(DETAILS, "utf8"));
const wiz = stripSweep(fs.readFileSync(WIZ, "utf8"));
const mem = stripSweep(fs.readFileSync(MEM, "utf8"));
const tail = stripSweep(fs.readFileSync(TAIL, "utf8"));
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

// Part file = 7-line provenance header + verbatim zone body (measured at
// extraction time — C90 used 8, C91 used 7: measure, never assume).
const HEADER_LINES = 7;

// --- Pinned pre-cut artifact (source of truth: git 50a13b53, i.e. the file
// as C91 left it — fixture-free pattern per r18/r19/r20/r90/r91)
const PRE_CUT_SHA256 = "4f056b1025b220d2167ad3a26d4058f80333b54ba8aeb47eebb54e05357e5b0f"; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46b re-pin (2026-11-22, row 46 step 2): renderObProviderGrid deleted from connect-render (dead v2 ob- renderer) -978B/-16L. was 38ada2a7 (#4212 db6efdd32 beat 1313; was 5ea76b52)
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// THIS lineage total: -259 B / -1 line. HEAD_BYTES was re-based to 26887 at
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// 19 sites differ). Totals re-pinned to measured reassembly.
// Re-base 2026-11-11 (ring90 Hugo): measured reassembly, one attributed delta
// (+1489B / +23 lines) — no pin loosened, no content reversed:
//   +1489B  connect-generic.js — generic-wizard error handling ({success:false}
//           restores conn state, renders retry UI, escapes connId); shipped in
//           #1698's conflict resolution but it is product code, not sweep noise,
//           so the pin moves to it instead of a seam hiding it.
// Rule kept: pins stay byte-exact — any further drift still fails loudly.
// [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
const PRE_CUT_BYTES = 134819; // r46e re-pin (2026-11-22): wizard-v2 ob- trio deleted from head -1337B. was 135652 // r46b re-pin (2026-11-22): renderObProviderGrid deleted -978B. was 136630 (#4212 db6efdd32; was 136560)
const PRE_CUT_LINES = 3209; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): -38L (ob- trio). was 3241 // r46b re-pin (2026-11-22): -16L. was 3257 (#4212 db6efdd32; was 3254)

// --- Pinned post-cut geometry (C92 epoch) ---
const HEAD_BYTES = 26278; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): wizard-v2 ob- trio deleted from swept head -1337B/-38L. was 27111 // #4212 reformat re-pin (db6efdd32, beat 1313): head +70B/+3L catch-reflow; parts byte-identical; was 27041
const HEAD_LINES = 695; // +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged. // r46e re-pin (2026-11-22): -38L. was 727 // #4212 reformat re-pin (db6efdd32, beat 1313): head +70B/+3L catch-reflow; parts byte-identical; was 724
const PART_BYTES = 21621; // fay debt L229 re-pin: 12-helper split, zone -199B net of header growth; was 21820 #1847
const PART_LINES = 703; // fay debt L229 re-pin: 7 header + 696 zone; was 644

// --- Pinned zone body sha (measured by c92-recon-zc.cjs BEFORE the cut) ---
const ZONE_SHA256 = "d8244153cef03ead4e8474abef5f937a54416d244bb768f74b5004fb70195f4d"; // fay debt L229 re-pin: post-split zone; behaviour proven byte-identical (vm deep-compare, DEEP_EQUAL=true)

// Post-C92 the decl lives in the part, so the RIGHT anchor is the first
// head line after the zone: cancelMilestone (unique, stays head).
const END_ANCHOR = "function cancelMilestone() {";

function rebuildPreCut() {
  const capabilityBody = part.split("\n").slice(HEADER_LINES).join("\n");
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

  const c = vh119.indexOf(END_ANCHOR);
  if (c < 0) throw new Error("cancelMilestone anchor missing in head");
  // Cycle 101: Z-D cards zone carved into connect-cards.js; the zone sat
  // AFTER the capability splice point (cancelMilestone) at the MCP banner.
  const mIdx = vh119.indexOf("// ── MCP Connection Method Picker ──────────────────────────────");
  if (mIdx < 0 || mIdx < c) throw new Error("MCP banner anchor missing before capability zone");
  const cardsBody = stripSweep(fs.readFileSync(path.join(RENDERER, "js/connect-cards.js"), "utf8"))
    .split("\n")
    .slice(7)
    .join("\n");
  // Cycle 108: generic-wizard zone spliced at renderMacApps (after the MCP
  // banner). Pins UNCHANGED — c108-rebase.cjs proof at cut time.
  const gIdx = vh119.indexOf("function renderMacApps() {");
  if (gIdx < 0 || gIdx < mIdx) throw new Error("renderMacApps anchor missing/misplaced (mp<g)");
  const genericBody = stripSweep(
    fs.readFileSync(path.join(RENDERER, "js/connect-generic.js"), "utf8").split("\n").slice(7).join("\n"),
  );
  return {
    capabilityBody,
    rebuilt:
      vh119.slice(0, c) +
      capabilityBody +
      vh119.slice(c, mIdx) +
      cardsBody +
      vh119.slice(mIdx, gIdx) +
      genericBody +
      vh119.slice(gIdx),
  };
}

describe("AME Cycle 92: connect-capability.js extraction (wiring + lossless)", () => {
  it("G1: exactly one tag each, chain order tab→capability→oauth→details→wizard→memory→tail", () => {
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

  it("G2: headLeft + capabilityBody + headRight reassembles the pinned pre-cut file exactly", () => {
    const { rebuilt, capabilityBody } = rebuildPreCut();
    expect(Buffer.byteLength(rebuilt, "utf8")).toBe(PRE_CUT_BYTES);
    expect(crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex")).toBe(PRE_CUT_SHA256);
    expect((rebuilt.match(/\n/g) || []).length).toBe(PRE_CUT_LINES);
    // Post-cut geometry is pinned too — an accidental re-edit of either side
    // shifts bytes before the lineage pins above can notice.
    expect(Buffer.byteLength(head, "utf8")).toBe(HEAD_BYTES);
    expect((head.match(/\n/g) || []).length).toBe(HEAD_LINES);
    expect(Buffer.byteLength(part, "utf8")).toBe(PART_BYTES);
    expect((part.match(/\n/g) || []).length).toBe(PART_LINES);
    // The part body is pinned to the zone sha measured at recon time — the
    // round-trip above proves reassembly, this pin proves body immutability
    // even if BOTH sides were edited consistently.
    expect(crypto.createHash("sha256").update(capabilityBody, "utf8").digest("hex")).toBe(ZONE_SHA256);
  });

  it("G3: bare-identifier reconciliation — family symbol exact counts across all 7 files", () => {
    // [head, part(capability), oauth, details, wiz, mem, tail]
    expect(wordCount(head, "buildCapabilityGroups"), "head zero after C120 render cut").toBe(0);
    expect(wordCount(renderSrc, "buildCapabilityGroups"), "render caller (moved C120)").toBe(1);
    expect(wordCount(part, "buildCapabilityGroups"), "part header mention + decl").toBe(2);
    expect(wordCount(oauth, "buildCapabilityGroups"), "oauth zero").toBe(0);
    expect(wordCount(details, "buildCapabilityGroups"), "details zero").toBe(0);
    expect(wordCount(wiz, "buildCapabilityGroups"), "wiz zero").toBe(0);
    expect(wordCount(mem, "buildCapabilityGroups"), "mem zero").toBe(0);
    expect(wordCount(tail, "buildCapabilityGroups"), "tail auto-export rider").toBe(1);
    // the part owns the declaration exactly once (6-space fossil indent);
    // the head must not redeclare it.
    expect(
      part.split("\n").filter((l) => /^ {6}function buildCapabilityGroups\(/.test(l)).length,
      "declaration count in part",
    ).toBe(1);
    expect(
      head.split("\n").filter((l) => /^ {2,8}function buildCapabilityGroups\(/.test(l)).length,
      "must not be declared in head anymore",
    ).toBe(0);
  });

  it("G4: dead declarations stay head-owned, never resurrected", () => {
    const files = { head, part, oauth, details, wiz, mem, tail };
    for (const n of ["_scScanMap", "_scConnectedCfg"]) {
      expect(wordCount(head, n), n + " lives exactly once in head (the decl)").toBe(1);
      for (const [fname, content] of Object.entries(files)) {
        if (fname === "head") continue;
        expect(wordCount(content, n), n + " must not appear in " + fname).toBe(0);
      }
    }
  });

  it("G5: family consumer sites unchanged (tail rider + head runtime caller)", () => {
    // tail auto-export rider (column-0 window binding block)
    expect(tail).toContain("window.buildCapabilityGroups        = buildCapabilityGroups;");
    // head runtime caller inside renderResolvedIntegrationRegistry
    expect(renderSrc).toContain("const groups = buildCapabilityGroups("); // C120: call site moved into render
  });

  it("G6: both files parse (node --check)", () => {
    const ROOT = path.resolve(__dirname, "../../..");
    execFileSync("node", ["--check", HEAD], { timeout: 120000, cwd: ROOT, stdio: "pipe" });
    execFileSync("node", ["--check", PART], { timeout: 120000, cwd: ROOT, stdio: "pipe" });
  });

  it("G7: package.json knip.entry lists connect-capability.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-capability.js");
    expect(part.split("\n")[0]).toContain("AME Cycle 92");
    expect(part.split("\n")[0]).toContain("connect-capability.js");
    expect(part).toContain("MUST load AFTER");
  });
});
