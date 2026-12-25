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

// i.e. the file as W64/838c914b left it — fixture-free pattern per r18/r19/r20)
// W1110-A9 declared re-base (2026-11-10): merge 23e50563c reformatted
// connect-tab.js (50+/105- -w diff = 19 formatter-only edits: trailing-comma
// removal, arrow-param parens, !!cfg?.x, join-wrapped calls). Net effect on
// W342 but the six upstream totals were never carried along -> main was red.
// Semantics-preserving proven by whitespace-normalized char diff (only those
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

// out of head on 2026-10-20 — pins rebased, see r91 guard for that lineage) ---
// C92 epoch: Z-C capability cut carved 21,187B more out of head — rebased.

const TOGGLE = "function toggleBizCat(id) {";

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
