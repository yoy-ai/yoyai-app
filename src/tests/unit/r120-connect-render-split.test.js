/**
 * AME Cycle 120 (2026-10-21): connect-render.js extraction contract.
 *
 * The render/method/MCP family (renderConnectionMethodPicker / selectConnectionMethod /
 * renderMCPConnectionWizard / connectViaMCP / renderMacApps /
 * renderResolvedIntegrationRegistry / renderScGroups — zone L1078-1468 of the
 * pre-C120 connect-tab.js, 391 lines / 20,364B, proven safe by C119's zero-blade
 * census (c119-recon-output.txt: no IIFE wrapper, top-level let/const globals are
 * cross-file visible per C101 precedent, all consumers call-time) was carved
 * byte-verbatim into connect-render.js, a flat classic script loaded right after
 * connect-tab.js (before connect-cards.js), preserving original zone order.
 * Surgery by c120-split.cjs (staged assertions all green, round-trip exact).
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — script tag uniqueness + chain order tab→render→cards→generic→capability→tail.
 *  G2 — byte round-trip vs pinned pre-cut (git 4e15c4c9 blob, sha256 d845d78e…) + vh126:
 *       pre-cut = A + zoneBody + B, current tab === A + B exactly; zone body
 *       sha256 4c542562…; vh126 lineage: A+B === 0302d2a3 head (f8b3dcac);
 *       C126 re-base: post-cut geometry pinned 55,097B / 1,303 newlines;
 *       C131 re-base: onboarding trio (L868-994) cut to connect-onboarding.js — 49,681B / 1,176 NL.
 *  G3 — family reconciliation: 8 fns, each declared exactly once in render,
 *       never in tab; totals unchanged.
 *  G4 — zone banner gone from tab; family never re-declared there.
 *  G5 — consumer sites unchanged: tab call needles (renderScGroups(); ×3,
 *       await renderResolvedIntegrationRegistry();) + connect-tail.js
 *       auto-export riders (7) intact. [r46b 2026-11-22] renderObProviderGrid
 *       deleted — dead wizard-v2 ob- renderer (row 46 step 2, PR r46b).
 *  G6 — both files parse (node --check).
 *  G7 — package.json knip.entry lists connect-render.js; header provenance
 *       intact (first body line is the zone banner).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { ONBOARDING_BODY_131 } from "./helpers/onboarding-pin-131.cjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";
import { countMatches } from "../helpers/source-pin.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(__dirname, "../../renderer");
const HEAD = path.join(RENDERER, "js/connect-tab.js");
const RENDER = path.join(RENDERER, "js/connect-render.js");
const TAIL = path.join(RENDERER, "js/connect-tail.js");
const HTML = path.join(RENDERER, "index.html");
const PKG = path.resolve(__dirname, "../../../package.json");

const tab = fs.readFileSync(HEAD, "utf8");
const render = fs.readFileSync(RENDER, "utf8");
const tail = fs.readFileSync(TAIL, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));

const FNS = [
  "renderConnectionMethodPicker",
  "selectConnectionMethod",
  "renderMCPConnectionWizard",
  "connectViaMCP",
  "renderMacApps",
  "renderResolvedIntegrationRegistry",
  "renderScGroups",
];
const BANNER = "      // ── MCP Connection Method Picker ──────────────────────────────";
const HEADER_LINES = 10;
const ZONE_START = 1078; // 1-based line of banner in pre-cut
const ZONE_END = 1468; // 1-based last line (renderScGroups closing brace)
const PRE_SHA = "d845d78ec452597eec86832cb6d0e73a84feba042a67fe86386e86d40c16f72b";
const ZONE_SHA = "4c5425623b8135508dc3f18ac69082a22568b7e375c6f259b7e86dfb41b654bd";

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

describe("r120: connect-render.js split (C120)", () => {
  it("G1: script tag unique + chain order tab→render→cards→generic→capability→tail", () => {
    const tags = html
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith('<script defer src="js/connect-'));
    const order = tags.map((l) => l.match(/js\/(connect-[a-z-]+)\.js/)[1]);
    const expectOrder = [
      "connect-tab",
      "connect-render",
      "connect-cards",
      "connect-generic",
      "connect-capability",
      "connect-tail",
    ];
    let ei = 0;
    for (const t of order) if (t === expectOrder[ei]) ei++;
    expect(ei, `chain ${order.join("→")}`).toBe(expectOrder.length);
    expect((html.match(/connect-render\.js/g) || []).length).toBe(1);
  });

  it("G2: round-trip vs 4e15c4c9 + vh126 virtual head + C126 post-cut geometry", () => {
    const pre = execFileSync("git", ["show", "4e15c4c9:src/renderer/js/connect-tab.js"], {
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
    // vh126 virtual head = pre-cut minus C120 zone (junction preserved); lineage
    // proof: it equals the 0302d2a3 head C126 then cut zoneB from (sha f8b3dcac)
    const vh126 = A + B;
    expect(sha(vh126)).toBe("f8b3dcac707984c85e296fae002bfa57a9ed6b646d0605fde7d0a879cc1cc5c7");
    // current tab = vh126 minus C126 zoneB (L1156-1258), junction normalized
    const vhLines = vh126.split("\n");
    // C131 re-base (C132 fix3): the onboarding trio (5,416B) was then cut from
    // vh131 into connect-onboarding.js. String-index closure (sim-proven):
    // remove the zone at its index, restore the double-blank junction.
    let vh131 = vhLines.slice(0, 1156 - 1).join("\n") + "\n" + vhLines.slice(1258).join("\n").replace(/^\n/, ""); // vh126 minus zoneB (C131-era head; junction exactly as the C126 cut left it)
    const onbBody131 = ONBOARDING_BODY_131;
    // C134 re-base: perm-wizard family (L57-238, 8,444B) now lives in
    // connect-perm-wizard.js — splice it back (9-line header stripped) before the
    // onFileAccessToggle anchor; zone self-carries its trailing NL, no junction fixup.
    const wizBody134 = fs
      .readFileSync(path.join(RENDERER, "js/connect-perm-wizard.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    // C134 re-base, direction-aware (C135): vh131 is a DECONSTRUCTION (pinned pre-cut
    // → live tab); the pinned pre already carries the wizard family once, so the
    // rebuild must NOT splice wizBody134 back in. Instead the live tab equation gains
    // the wizard cut: noOnb134 = vh131 minus onboarding block, then tab = noOnb134
    // minus wizBody134 (both at their first occurrence, dup-guarded).
    const ob131Anchor = vh131.indexOf("      function obSetStep(n) {");
    expect(ob131Anchor).toBe(vh131.lastIndexOf("      function obSetStep(n) {"));
    const Z131 = vh131.indexOf(onbBody131);
    expect(Z131).toBe(vh131.lastIndexOf(onbBody131));
    expect(vh131.slice(0, Z131).endsWith("}\n\n")).toBe(true);
    const noOnb134 = vh131.slice(0, Z131) + "\n" + vh131.slice(ob131Anchor);
    expect(noOnb134.indexOf(wizBody134)).toBe(noOnb134.lastIndexOf(wizBody134));
    // C631 re-base, direction-aware: the live tab also lost the provider-hint
    // trio to connect-hints.js — remove hintsBody631 (first occurrence,
    // dup-guarded) on top of the wizard removal.
    const noHints631 = noOnb134.replace(wizBody134, "");
    const hintsBody631 = fs
      .readFileSync(path.join(RENDERER, "js/connect-hints.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    expect(noHints631.indexOf(hintsBody631)).toBe(noHints631.lastIndexOf(hintsBody631));
    // C632 re-base, direction-aware: the live tab then lost the scan/security
    // family to connect-scan.js. The pre-C631 scan region still contained the
    // hints trio INSIDE it, so scanBody632 only becomes a contiguous substring
    // AFTER the hints removal — chain the two removals, both dup-guarded.
    const scanBody632 = fs
      .readFileSync(path.join(RENDERER, "js/connect-scan.js"), "utf8")
      .split("\n")
      .slice(9)
      .join("\n");
    const noScan632 = noHints631.replace(hintsBody631, "");
    expect(noScan632.indexOf(scanBody632)).toBe(noScan632.lastIndexOf(scanBody632));
    // W342 re-base: merge lane reshaped live tab (de-indent + deeper carve).
    // The historical round-trip still reconstructs the last pre-merge epoch
    // blob; [Charles 11:05 2026-11-13] the byte-equal verdict is now a sha256
    // content snapshot: a sanctioned refactor of the tab (or any carved part)
    // re-pins IN THE SAME PR; unexpected drift fails with a drift report.
    const ROOT120 = path.resolve(__dirname, "../../..");
    const legacyTab120 = execFileSync("git", ["show", "23e50563c^:src/renderer/js/connect-tab.js"], {
      timeout: 120000,
      cwd: ROOT120,
      maxBuffer: 64 * 1024 * 1024,
    }).toString();
    const tabEqBlob = noScan632.replace(scanBody632, "");
    // Unconditional lineage shape (refactor-proof, no rebuilt bytes): the
    // deconstruction must have actually removed all three carved families —
    // if the split is ever undone, these bodies reappear and this fails loudly.
    expect(tabEqBlob.includes(wizBody134)).toBe(false);
    expect(tabEqBlob.includes(hintsBody631)).toBe(false);
    expect(tabEqBlob.includes(scanBody632)).toBe(false);
    expectPinSnapshot("r120-connect-tab-vs-w342-blob", snapshotOf(tabEqBlob), {
      context: {
        pin_commit: "23e50563c^",
        note: "deconstructed tab (pre-cut minus zones) vs W342 pre-merge epoch blob",
      },
    });
    // live tab geometry (WIZARD-V3 epoch, e0a08ff02 #1789) — snapshot, not hard
    // constants; the painful 27389->27543 / 723->725 re-pin loop is now one command.
    // #4212 re-pin (db6efdd32, beat 1419): catch-reflow + gpt-image-2 registry truth,
    // 27543->27653B / 725->736L (same +110B family as r18/r19).
    // [2026-11-23 02:28 Charles re-pin] +504B from #4402 (onboarding first-impression, skip-race guard). Declared, not dodged.
    expectPinSnapshot("r120-connect-tab-live", snapshotOf(tab), {
      context: { epoch: "WIZARD-V3", note: "live connect-tab.js shape at last sanctioned re-pin" },
    });
    // render file body — snapshot (structural lineage proof lives in G3 family
    // reconciliation + G7 header provenance, both unconditional).
    const renderBody = render.split("\n").slice(HEADER_LINES).join("\n");
    expectPinSnapshot("r120-connect-render-body", snapshotOf(renderBody), {
      context: { pin_commit: "4e15c4c9", note: "connect-render.js body = pre-cut zone L1078-1468" },
    });
  });

  it("G3: family reconciliation — 8 fns, exact counts", () => {
    for (const fn of FNS) {
      const re = new RegExp(`function ${fn}\\b`);
      expect(countMatches(tab, re), `${fn} in tab`).toBe(0);
      expect(countMatches(render, re), `${fn} in render`).toBe(1);
    }
  });

  it("G4: zone banner gone from tab; family never re-declared there", () => {
    expect(tab).not.toContain("MCP Connection Method Picker ─");
    for (const fn of FNS) expect(tab).not.toContain(`function ${fn}(`);
    // [r46b 2026-11-22] renderObProviderGrid DELETED (dead wizard-v2 ob-grid
    // renderer; onboarding-wizard v3 owns provider pick). Deletion guard: no
    // declaration or rider anywhere. NOTE: connect-tab.js's live selectObProvider
    // still queries "#ob-provider-grid > div" — that fallback chain is row 46
    // step 3 scope, NOT covered by this guard.
    for (const src of [tab, render, tail]) {
      expect(src.includes("renderObProviderGrid"), "ob-grid renderer must stay deleted").toBe(false);
    }
    expect(render.includes("ob-provider-grid"), "render must not paint the dead grid id").toBe(false);
    expect(tail.includes("renderObProviderGrid"), "tail rider must stay deleted").toBe(false);
  });

  it("G5: consumer sites unchanged — tab call needles + tail riders (8)", () => {
    expect((tab.match(/renderScGroups\(\);/g) || []).length).toBe(3);
    expect(tab).toContain("await renderResolvedIntegrationRegistry();");
    const riders = [
      "window.connectViaMCP = connectViaMCP;",
      "window.renderConnectionMethodPicker = renderConnectionMethodPicker;",
      "window.renderMCPConnectionWizard = renderMCPConnectionWizard;",
      "window.renderMacApps = renderMacApps;",
      "window.renderResolvedIntegrationRegistry = renderResolvedIntegrationRegistry;",
      "window.renderScGroups = renderScGroups;",
      "window.selectConnectionMethod = selectConnectionMethod;",
    ];
    for (const r of riders) expect(tail, r).toContain(r);
  });

  it("G6: both files parse (node --check)", () => {
    for (const f of [HEAD, RENDER]) {
      expect(() => execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" }), f).not.toThrow();
    }
  });

  it("G7: knip.entry lists connect-render.js; header provenance intact", () => {
    expect(pkg.knip.entry).toContain("src/renderer/js/connect-render.js");
    const hdr = render.split("\n").slice(0, HEADER_LINES).join("\n");
    expect(hdr).toContain("AME Cycle 120");
    expect(hdr).toContain("connect-render.js");
    expect(hdr).toContain("connect-tab.js");
    expect(render.split("\n")[HEADER_LINES]).toBe(BANNER);
  });
});
