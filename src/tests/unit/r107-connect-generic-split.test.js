/**
 * AME Cycle 108 (2026-10-20): connect-generic.js extraction contract.
 *
 * The Z-E generic-wizard family (renderGenericWizardAPI / saveGenericAPIKey /
 * renderConnectorFields (fossil 12-space indent, top-level per AST) /
 * renderCLIAuthWizard / verifyCLITool / renderGenericWizard — zone L1270-1586
 * of the pre-C108 connect-tab.js, 317 lines / 16,372B, proven safe by the
 * dead session's c106-recon3.cjs: every consumer is call-time (head call
 * sites L421/L1141 + connect-tail.js auto-export riders); the zone's only
 * cross-file touches are head-owned symbols used inside its own function
 * bodies) was carved byte-verbatim into connect-generic.js, a flat classic
 * script loaded between connect-cards.js and connect-capability.js
 * (preserves original zone order: cards < generic < capability < …).
 * See r18/r19/r20/r33/r90/r91/r92/r101/w64/w67 for rebased siblings.
 *
 * Guards (C101 seven-guard pattern):
 *  G1 — script tag uniqueness + chain order tab→cards→generic→capability.
 *  G2 — single sha256 content pin on the extracted part body. The part is
 *       byte-identical to the zone measured at recon time; nothing else is
 *       pinned. [r107 debt-0] The former G2 pinned the HOST's byte geometry
 *       (27,041B/724NL pre-cut 92,300B/2,095NL) and rebuilt the pre-cut file
 *       by re-splicing 6 sibling parts with hardcoded 9/10-line header
 *       offsets. That round-trip had drifted into theatre: a 5-string
 *       seam8ReverseHead reverse-map adapter stripped 502B of catch
 *       annotations off live connect-tab.js purely to reproduce the stale
 *       number it then asserted (live was already 27,543B/725NL). Three
 *       re-pin generations (W342 → W1110 seam-8 → WIZARD-V3) had accumulated
 *       on top. Same retirement as r125/r149/r23/r99.
 *  G3 — bare-identifier reconciliation: 6 family fns, exact counts across
 *       head/part/tail (zero lost, zero new); each declared exactly once in
 *       the part, never in head; cross-family totals unchanged.
 *  G4 — the zone banner is gone from head and the family is never
 *       re-declared there.
 *  G5 — consumer sites unchanged: head call-time callers intact; tail
 *       auto-export riders (6) intact.
 *  G6 — both files parse (node --check).
 *  G7 — package.json knip.entry lists connect-generic.js; header provenance
 *       intact (first body line is the zone banner).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { wordCount } from "./helpers/word-count.js"; // [debt 115] single owner (was 5 hand copies)

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const GENERIC = path.join(RENDERER, "js/connect-generic.js");
const CARDS = path.join(RENDERER, "js/connect-cards.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const head = fs.readFileSync(HEAD, "utf8");
const generic = fs.readFileSync(GENERIC, "utf8");
const cards = fs.readFileSync(CARDS, "utf8");
const tail = fs.readFileSync(TAIL, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

// Part file = 7-line provenance header + verbatim zone body.
const HEADER_LINES = 7;

// --- The one pin: sha256 of the extracted zone body (measured by
// c106-recon2/recon3 BEFORE the cut, unchanged across every re-base since —
// a genuine content identity, not a host-geometry proxy).
const ZONE_SHA256 = "2118e4d2cc3db7a7c9f2ab4759adea92dd325a9b5e86b8cfa5c1e947245463c8"; // W1110-A140 re-base

const ZONE_BANNER = "      // ── Fallback API wizard for apps that also support MCP ──";

function sha(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

describe("AME Cycle 108: connect-generic.js extraction (wiring + lossless)", () => {
  it("G1: exactly one tag each, chain order tab→cards→generic→capability", () => {
    const chain = ["js/connect-tab.js", "js/connect-cards.js", "js/connect-generic.js", "js/connect-capability.js"];
    const idx = chain.map((t) => html.indexOf('<script defer src="' + t + '">'));
    chain.forEach((t) => {
      expect(idx[chain.indexOf(t)], t + " tag missing").toBeGreaterThan(-1);
      expect(html.split('<script defer src="' + t + '">').length, t + " tag not unique").toBe(2);
    });
    for (let i = 1; i < idx.length; i++) {
      expect(idx[i], chain[i] + " must load after " + chain[i - 1]).toBeGreaterThan(idx[i - 1]);
    }
  });

  it("G2: part body is byte-identical to the extracted zone (single sha256 content pin)", () => {
    const lines = generic.split("\n");
    // Header is exactly the provenance block, then the zone body verbatim.
    expect(lines.length, "part must be header + body").toBeGreaterThan(HEADER_LINES);
    expect(lines[HEADER_LINES], "first body line is the zone banner").toBe(ZONE_BANNER);
    const body = lines.slice(HEADER_LINES).join("\n");
    expect(sha(body), "zone body content identity").toBe(ZONE_SHA256);
  });

  it("G3: bare-identifier reconciliation — 6 family fns, exact counts across head/part/tail", () => {
    // [name, head, part, tail] — part counts include the provenance-header
    // mention + the declaration (+ intra-zone refs), measured post-cut.
    const FAM = [
      ["renderGenericWizard", 0, 3, 1], // head: call site L421 only
      ["renderGenericWizardAPI", 0, 4, 1], // C120: caller moved to connect-render.js
      // A140: +1 intra-zone ref — the retry hook (window._connGenericRetry)
      // re-renders the API-key wizard after a rejected credential.
      ["saveGenericAPIKey", 0, 3, 1],
      ["renderConnectorFields", 0, 3, 1],
      ["renderCLIAuthWizard", 0, 3, 1],
      ["verifyCLITool", 0, 3, 1],
    ];
    for (const [n, h, p, t] of FAM) {
      expect(wordCount(head, n), n + " head").toBe(h);
      expect(wordCount(generic, n), n + " part").toBe(p);
      expect(wordCount(tail, n), n + " tail").toBe(t);
      // declared exactly once in the part, never in head
      expect(new RegExp("function " + n + "\\s*\\(").test(generic), n + " decl in part").toBe(true);
      expect(new RegExp("function " + n + "\\s*\\(").test(head), n + " NOT decl in head").toBe(false);
    }
    // cross-family total unchanged by the cut (5 before in pre-cut head == 5 now)
    expect(wordCount(head, "renderBizCategories") + wordCount(cards, "renderBizCategories")).toBe(5);
    expect(wordCount(generic, "renderBizCategories"), "generic consumers").toBe(2);
  });

  it("G4: zone banner gone from head; family never re-declared there", () => {
    expect(head.includes(ZONE_BANNER)).toBe(false);
    for (const n of [
      "renderGenericWizardAPI",
      "saveGenericAPIKey",
      "renderConnectorFields",
      "renderCLIAuthWizard",
      "verifyCLITool",
    ]) {
      expect(head.includes("function " + n + "("), n + " must not re-appear in head").toBe(false);
    }
    expect(head.startsWith("// === Connect Tab"), "head docblock header intact").toBe(true);
  });

  it("G5: consumer sites unchanged — head call-time callers + tail auto-export riders", () => {
    // head call-time consumers still present (post-zone head)
    expect(fs.readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8")).toContain("renderGenericWizard(appId);"); // C632: caller moved to connect-scan.js // C120: caller stays head-side
    expect(fs.readFileSync(path.join(RENDERER, "js/connect-render.js"), "utf8")).toContain(
      "renderGenericWizardAPI(appId, catApp);",
    );
    // tail auto-export riders (6) still present
    expect(tail).toContain("window.renderGenericWizard = renderGenericWizard;");
    expect(tail).toContain("window.renderGenericWizardAPI = renderGenericWizardAPI;");
    expect(tail).toContain("window.saveGenericAPIKey = saveGenericAPIKey;");
    expect(tail).toContain("window.renderConnectorFields = renderConnectorFields;");
    expect(tail).toContain("window.renderCLIAuthWizard = renderCLIAuthWizard;");
    expect(tail).toContain("window.verifyCLITool = verifyCLITool;");
  });

  it("G6: both files parse (node --check)", () => {
    for (const f of [HEAD, GENERIC]) {
      expect(() => execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" }), f).not.toThrow();
    }
  });

  it("G7: package.json knip.entry lists connect-generic.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-generic.js");
    const hdr = generic.split("\n").slice(0, HEADER_LINES).join("\n");
    expect(hdr).toContain("AME Cycle 106"); // surgery session's cycle label (collision noted in MISSION)
    expect(hdr).toContain("connect-generic.js");
    expect(hdr).toContain("connect-tab.js");
    expect(generic.split("\n")[HEADER_LINES]).toBe(ZONE_BANNER);
  });
});
