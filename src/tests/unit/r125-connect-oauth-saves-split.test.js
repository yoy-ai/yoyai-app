/**
 * AME Cycle 126 (2026-10-21): connect-oauth.js extraction contract.
 *
 * The zoneB OAuth saves family (saveGoogleOAuthCredentials @L1156 /
 * saveMicrosoftOAuthCredentials @L1210, zone L1156-1258 = 103 lines / 3,515B,
 * sha f0dc50e1, dual-side single-newline junction) was carved byte-verbatim
 * from connect-tab.js (pre-cut sha f8b3dcac, 58,613B / 1,407 newlines) into
 * connect-oauth.js, a flat classic script loaded right after connect-render.js.
 * Externals are call-time: closeGoogle/MicrosoftOAuthConfigModal (connect-tab),
 * startGoogle/MicrosoftOAuthFlow (connect-oauth-test), showToast (ui-utilities
 * window export), saveCredentials (window.YOY.oauth bridge). Consumers:
 * index.html onclick L15965/16188 + connect-tail.js riders L380/381.
 * Post-cut tab: 55,097B / 1,303 newlines (C126; C131: 49,681B / 1,176 NL
 * to single blank line per C120 mode). Surgery by c126-split.cjs.
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — script tag unique + chain order tab→render→oauth→cards→generic→capability→tail.
 *  G2 — byte round-trip vs pinned pre-cut (git 0302d2a3 blob, sha f8b3dcac):
 *       pre-cut = A + zoneBody + B; current tab === A + B with junction
 *       normalized (leading newline of B stripped); zone sha f0dc50e1;
 *       post-cut geometry 55,097B / 1,303 newlines (C131: 49,681 / 1,176).
 *       [C753 re-base] pre-cut→tab reconstruction retired (tab legit-evolved past
 *       pre-cut, content ratio 0.309); G2 = pin sha + zone sha + zone→oauth
 *       byte-verbatim + post-cut geometry.
 *  G3 — family reconciliation: 2 fns declared exactly once in oauth, never in tab.
 *  G4 — zone needles gone from tab (google-client-id-input etc.), never re-declared.
 *  G5 — consumer sites unchanged: index.html onclick needles + connect-tail
 *       riders L380/381 intact.
 *  G6 — both files parse (node --check).
 *  G7 — package.json knip.entry lists connect-oauth.js; header provenance intact.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OAUTH_PINNED_126 } from "./helpers/oauth-pin-126.cjs";
import { countMatches } from "../helpers/source-pin.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const OAUTH = path.join(RENDERER, "js/connect-oauth.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const tab = fs.readFileSync(HEAD, "utf8");
const oauth = fs.readFileSync(OAUTH, "utf8");
const tail = fs.readFileSync(TAIL, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

const FNS = ["saveGoogleOAuthCredentials", "saveMicrosoftOAuthCredentials"];
const HEADER_LINES = 10;
const ZONE_START = 1156; // 1-based line of saveGoogleOAuthCredentials decl in pre-cut
const ZONE_END = 1258; // 1-based last line (saveMicrosoftOAuthCredentials closing brace)
const PRE_SHA = "f8b3dcac707984c85e296fae002bfa57a9ed6b646d0605fde7d0a879cc1cc5c7";
const ZONE_SHA = "f0dc50e1e6c4f16f42e44257e8ab109d2f81f80a4c57acd2a7f80acbc53c532a";

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// [C782 content pin] the part file's identity is its sha256, not its byte count.
// Replaces the seam8ReverseTab reverse-map replay corpus (30 lines, 4 embedded
// empty-catch anchor literals) whose only job was unwinding the #1698
// comment-only annotations so two numeric host-geometry pins stayed exact.
// Same conversion as r149 (7825ffa8e): one content pin, no replay corpus.
const OAUTH_SHA = "ecfe3e08089875caf81a4d6cfd2d96e4f537c9536681fb7191a8c84f644a4853"; // sha256(connect-oauth.js, debt 2026-11-13 twin collapse)

describe("r125: connect-oauth.js saves split (C126)", () => {
  it("G1: script tag unique + chain order tab→render→oauth→cards→generic→capability→tail", () => {
    const tags = html
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith('<script defer src="js/connect-'));
    const order = tags.map((l) => l.match(/js\/(connect-[a-z-]+)\.js/)[1]);
    const expectOrder = [
      "connect-tab",
      "connect-render",
      "connect-oauth",
      "connect-cards",
      "connect-generic",
      "connect-capability",
      "connect-tail",
    ];
    let ei = 0;
    for (const t of order) if (t === expectOrder[ei]) ei++;
    expect(ei, `chain ${order.join("→")}`).toBe(expectOrder.length);
    expect((html.match(/js\/connect-oauth\.js/g) || []).length).toBe(1);
  });

  it("G2: byte round-trip vs pinned pre-cut (0302d2a3) + post-cut geometry", () => {
    const pre = execFileSync("git", ["show", "0302d2a3:src/renderer/js/connect-tab.js"], {
      timeout: 120000,
      cwd: path.resolve(__dirname, "../../../"),
      stdio: "pipe",
      maxBuffer: 32 * 1024 * 1024,
    }).toString("utf8");
    expect(sha(pre)).toBe(PRE_SHA);
    const preLines = pre.split("\n");
    const A = preLines.slice(0, ZONE_START - 1).join("\n") + "\n";
    const zoneBody = preLines.slice(ZONE_START - 1, ZONE_END).join("\n") + "\n";
    const B = preLines.slice(ZONE_END).join("\n");
    expect(sha(zoneBody)).toBe(ZONE_SHA);
    expect(pre).toBe(A + zoneBody + B);
    // [C753 re-base] Full pre-cut→tab reconstruction retired: the tab has
    // legitimately evolved far past the 0302d2a3 pre-cut (mac-apps result
    // rendering, milestone-cancel bridge, working-key gate, disconnect-confirm —
    // 23e50563c sync wave + later feature waves; tab→pre content ratio 0.309,
    // evolution-dominated). Lineage intent preserved where it still holds:
    // pre-cut pin sha + zone sha (above), zone→oauth byte-verbatim (below),
    // family single-declaration (G3), needle absence (G4).
    // [C782 content pin] the extracted file's identity is its sha256, not the host's
    // byte count. Replaces two numeric geometry pins (27041B / 724NL) that had to be
    // hand-re-pinned on every legitimate host edit — W348 re-base, W1110 seam-8
    // re-base, WIZARD-V3 re-pin: three generations of re-pin churn for zero extra
    // guarantee. G3 (single declaration) + G4 (zone needles gone from tab) already
    // prove the zone never came back; this pin still fails loudly if the part moves.
    expect(sha(oauth)).toBe(OAUTH_SHA);
    // [debt 2026-11-13] byte-verbatim replay retired (twin collapse): lineage
    // pinned to blob 8d8aaba6d (sha e4d94f0a…), shared via oauth-pin-126.cjs.
    expect(sha(OAUTH_PINNED_126)).toBe("e4d94f0aa89bf31319ef05d02933576cda250fccf47284e3a91b01472b0e7034");
    expect(OAUTH_PINNED_126.split("\n").slice(HEADER_LINES).join("\n")).toBe(zoneBody);
  });

  it("G3: family reconciliation — 2 fns, exact counts", () => {
    for (const fn of FNS) {
      const re = new RegExp(`async function ${fn}\\b`);
      expect(countMatches(tab, re), `${fn} in tab`).toBe(0);
      expect(countMatches(oauth, re), `${fn} in oauth`).toBe(1);
    }
  });

  it("G4: zone needles gone from tab; family never re-declared there", () => {
    expect(tab).not.toContain("google-client-id-input");
    expect(tab).not.toContain("microsoft-client-id-input");
    for (const fn of FNS) expect(tab).not.toContain(`function ${fn}(`);
    // zone needle lives in oauth exactly once (OAUTH_SAVES spec row)
    expect((oauth.match(/google-client-id-input/g) || []).length).toBe(1);
  });

  it("G5: consumer sites unchanged — onclick needles + tail riders", () => {
    expect(html).toContain('onclick="saveGoogleOAuthCredentials()"');
    expect(html).toContain('onclick="saveMicrosoftOAuthCredentials()"');
    expect(tail).toContain("window.saveGoogleOAuthCredentials   = saveGoogleOAuthCredentials;");
    expect(tail).toContain("window.saveMicrosoftOAuthCredentials = saveMicrosoftOAuthCredentials;");
  });

  it("G6: both files parse (node --check)", () => {
    for (const f of [HEAD, OAUTH]) {
      expect(() => execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" }), f).not.toThrow();
    }
  });

  it("G7: knip.entry lists connect-oauth.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-oauth.js");
    const hdr = oauth.split("\n").slice(0, HEADER_LINES).join("\n");
    expect(hdr).toContain("AME Cycle 126");
    expect(hdr).toContain("connect-oauth.js");
    expect(hdr).toContain("connect-tab.js");
    expect(oauth.split("\n")[HEADER_LINES]).toBe("      async function saveGoogleOAuthCredentials() {");
  });
});
