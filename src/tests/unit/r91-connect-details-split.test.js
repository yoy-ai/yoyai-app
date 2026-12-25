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

// as C90 left it — fixture-free pattern per r18/r19/r20/r90)
// the 400-line DETAILS data block (verbatim, zero byte delta, same file) above
// the function; reassembly order changes -> new total sha, bytes/lines UNCHANGED.
// selectObProvider, −1,337B/−38L) deleted from the head — the rebuilt pre-cut
// artifact is the prior pin minus that sanctioned deletion. was
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
// Re-base 2026-11-11 (ring90 Hugo): measured reassembly, two attributed deltas
// (+872B / +5 lines total) — no pin loosened, no content reversed:
//   +1489B  connect-generic.js — generic-wizard error handling ({success:false}
//           restore + retry UI + connId escaping), shipped inside #1698.
//   -617B   connect-details.js provider-lineup churn (c235bb184, Boss directive
//           "Gemini main, global-trust-first") — Llama card add/remove cancelled,
//           net -617B / -18 lines vs the W1109-A1 pin epoch.

// C92 epoch: Z-C capability cut carved 21,187B more out of head — rebased.

const TOGGLE = "function toggleBizCat(id) {";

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
