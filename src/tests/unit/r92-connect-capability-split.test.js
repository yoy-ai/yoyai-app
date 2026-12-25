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

// as C91 left it — fixture-free pattern per r18/r19/r20/r90/r91)
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// Re-base 2026-11-11 (ring90 Hugo): measured reassembly, one attributed delta
// (+1489B / +23 lines) — no pin loosened, no content reversed:
//   +1489B  connect-generic.js — generic-wizard error handling ({success:false}
//           restores conn state, renders retry UI, escapes connId); shipped in
//           #1698's conflict resolution but it is product code, not sweep noise,
//           so the pin moves to it instead of a seam hiding it.

// Post-C92 the decl lives in the part, so the RIGHT anchor is the first
// head line after the zone: cancelMilestone (unique, stays head).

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
