/**
 * r33 — biz-catalogue.js pure-data split contract (AME Cycle 27; mid-split ratchet C703).
 *
 * WHAT HAPPENED
 * -------------
 * biz-catalogue.js (44,317B / 1,294 lines) was split at HEAD pin b50b6723:
 *   zone L644-1275 (632 lines, 21,626B) -> src/renderer/js/biz-catalogue-extended.js
 *     (categories 8-15 of BIZ_CATALOGUE: developer, design, support,
 *      scheduling, storage, smarthome, office, ai-research — 100% pure
 *      data, zero executable code, proven by grep sweeps at recon time)
 *   head = A(L1-643) + spread seam + B(L1276-end) = 22,340B — under the
 *     40k red line. Part lands at 22,412B — both sides clear the line.
 *
 * C703 RATCHET (mid category-band split, C690 pin-ratchet pattern):
 *   zone L337-643 (307 lines, 10,390B) -> src/renderer/js/biz-catalogue-core-mid.js
 *     (categories 5-7 of BIZ_CATALOGUE: communication, ecommerce,
 *      marketing — pure data, swept below). L337 is the communication
 *      OPENER `{`; the earlier dossier's L338 start would have orphaned it.
 *     Part lands at 10,791B/315L; head = L1-336 + mid seam + extended-seam
 *     tail (the Cycle 27 geometry) = 11,982B/357L — all under the line.
 *     Every changed assertion is documented inline as C703 below.
 *
 * GEOMETRY: tail-split (Cycle 27) then mid-split (C703). Both parts load
 * BEFORE head in the defer chain (part-before-head, classic scripts share
 * global lexical scope). Spread order mid-then-extended preserves element
 * order: cats 1-4, then 5-7, then 8-15.
 *
 * Consumers: BIZ_CATALOGUE is referenced by exactly four files, one mention
 * each (connect-tab.js, connect-cards.js, connect-render.js,
 * connect-generic.js), always at call-time — defer order is load-bearing
 * but call-order safe. _CASA_GATED stays in the head (declared L8,
 * zero external consumers).
 *
 * Lineage: zone bytes are taken from `git show <pin>:<path>` at runtime —
 * no fixture files, no hand-copied hashes (Cycle 19 rule).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const PIN = "b50b67237cfba0624d4ed0283bb98631fc0eed11";
const HEADF = "src/renderer/js/biz-catalogue.js";
const PART = "src/renderer/js/biz-catalogue-extended.js";
const PART_MID = "src/renderer/js/biz-catalogue-core-mid.js";
const HTML = "src/renderer/index.html";
const CONSUMER = "src/renderer/js/connect-tab.js";
const RED_LINE = 40960; // scanner threshold: find -size +40k
// Cycle 27 tail zone: pin L644..L1275 inclusive.
const ZONE_START = 644;
const ZONE_END = 1275;
// C703 mid zone: pin L337..L643 inclusive (L337 = communication opener).
const MID_START = 337;
const MID_END = 643;

const headSrc = fs.readFileSync(path.join(ROOT, HEADF), "utf8");
const partSrc = fs.readFileSync(path.join(ROOT, PART), "utf8");
const partMidSrc = fs.readFileSync(path.join(ROOT, PART_MID), "utf8");
const git = (file, rev = PIN) =>
  execFileSync("git", ["show", `${rev}:${file}`], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

const gitLines = () => git(HEADF).split("\n");
// tail zone: L644..L1275 inclusive.
const zone = () =>
  gitLines()
    .slice(ZONE_START - 1, ZONE_END)
    .join("\n");
// C703 mid zone: L337..L643 inclusive.
const zoneMid = () =>
  gitLines()
    .slice(MID_START - 1, MID_END)
    .join("\n");

const TAIL_CATS = ["developer", "design", "support", "scheduling", "storage", "smarthome", "office", "ai-research"];
// C703: categories 5-7 moved out of the head into the mid part.
const MID_CATS = ["communication", "ecommerce", "marketing"];
// C703: head keeps exactly the first four categories.
const HEAD_CATS = ["architecture", "finance", "crm", "projects"];

describe("r33 biz-catalogue.js pure-data split (Cycle 27; mid-split ratchet C703)", () => {
  it("G1: index.html loads both parts immediately BEFORE biz-catalogue.js", () => {
    const html = fs.readFileSync(path.join(ROOT, HTML), "utf8");
    const midTag = '<script defer src="js/biz-catalogue-core-mid.js"></script>';
    const partTag = '<script defer src="js/biz-catalogue-extended.js"></script>';
    const headTag = '<script defer src="js/biz-catalogue.js"></script>';
    const m = html.indexOf(midTag);
    const p = html.indexOf(partTag);
    const h = html.indexOf(headTag);
    expect(m).toBeGreaterThanOrEqual(0);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(h).toBeGreaterThanOrEqual(0);
    // adjacency: nothing but whitespace between mid and extended tags
    expect(html.slice(m + midTag.length, p)).toMatch(/^\s+$/);
    // C703: adjacency preserved between extended and head tags
    expect(html.slice(p + partTag.length, h)).toMatch(/^\s+$/);
  });

  it("G2: extended part unchanged — 5-line header + blank + decl + byte-verbatim zone from git pin", () => {
    const lines = partSrc.split("\n");
    expect(lines[5]).toBe(""); // line 6 = blank separator
    const hdr = lines.slice(0, 5).join("\n");
    expect(hdr).toContain("tail-split from biz-catalogue.js (AME Cycle 27)");
    const decl = "      const BIZ_CATALOGUE_EXTENDED = [";
    const close = "      ];";
    expect(lines[6]).toBe(decl);
    expect(partSrc).toBe(hdr + "\n\n" + decl + "\n" + zone() + "\n" + close + "\n");
  });

  // C703: new gate — mid part mirrors G2's structure byte-for-byte.
  it("G2M: mid part — 5-line header + blank + decl + byte-verbatim mid zone from git pin", () => {
    const lines = partMidSrc.split("\n");
    expect(lines[5]).toBe(""); // line 6 = blank separator
    const hdr = lines.slice(0, 5).join("\n");
    expect(hdr).toContain("mid-split from biz-catalogue.js (AME Cycle C703)");
    const decl = "      const BIZ_CATALOGUE_CORE_MID = [";
    const close = "      ];";
    expect(lines[6]).toBe(decl);
    expect(partMidSrc).toBe(hdr + "\n\n" + decl + "\n" + zoneMid() + "\n" + close + "\n");
  });

  it("G3: tail zone is pure data — 8 tail categories, 59 apps, zero executable tokens", () => {
    const z = zone();
    expect(z.startsWith("        {")).toBe(true); // L644 developer opens
    expect(z.endsWith("        },")).toBe(true); // L1275 ai-research closes
    const cats = [...z.matchAll(/^          id: "([^"]+)\",?$/gm)].map((m) => m[1]);
    expect(cats).toEqual(TAIL_CATS);
    const apps = [...z.matchAll(/^              id: "([^"]+)\",?$/gm)].map((m) => m[1]);
    expect(apps.length).toBe(59);
    expect(new Set(apps).size).toBe(59); // zero duplicate ids
    for (const bad of ["function ", "=>", "await ", "window.", "document.", "require(", "`", "addEventListener"]) {
      expect(z.includes(bad)).toBe(false);
    }
  });

  // C703: new gate — mid zone purity, same sweep battery as G3.
  it("G3M: mid zone is pure data — 3 mid categories, 30 apps, zero executable tokens", () => {
    const z = zoneMid();
    expect(z.startsWith("        {")).toBe(true); // L337 communication opens
    expect(z.endsWith("        },")).toBe(true); // L643 marketing closes
    const cats = [...z.matchAll(/^          id: "([^"]+)\",?$/gm)].map((m) => m[1]);
    expect(cats).toEqual(MID_CATS);
    const apps = [...z.matchAll(/^              id: "([^"]+)\",?$/gm)].map((m) => m[1]);
    expect(apps.length).toBe(30);
    expect(new Set(apps).size).toBe(30); // zero duplicate ids
    for (const bad of ["function ", "=>", "await ", "window.", "document.", "require(", "`", "addEventListener"]) {
      expect(z.includes(bad)).toBe(false);
    }
  });

  it("G4: package.json knip entries registered for both parts", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const entries = pkg.knip.entry;
    expect(entries).toContain("src/renderer/js/biz-catalogue-core-mid.js");
    expect(entries).toContain("src/renderer/js/biz-catalogue-extended.js");
    expect(entries).toContain("src/renderer/js/biz-catalogue.js");
    // alphabetical order preserved across the whole insertion
    expect(entries.indexOf("src/renderer/js/biz-catalogue-core-mid.js")).toBeLessThan(
      entries.indexOf("src/renderer/js/biz-catalogue-extended.js"),
    );
    expect(entries.indexOf("src/renderer/js/biz-catalogue-extended.js")).toBeLessThan(
      entries.indexOf("src/renderer/js/biz-catalogue.js"),
    );
  });

  it("G5: header provenance + consumer files untouched by the splits", () => {
    const hdr = partSrc.split("\n").slice(0, 5).join("\n");
    expect(hdr).toContain("Pure data, zero executable code");
    expect(hdr).toContain("categories 8-15 of BIZ_CATALOGUE");
    // C703: mid part provenance
    const hdrMid = partMidSrc.split("\n").slice(0, 5).join("\n");
    expect(hdrMid).toContain("Pure data, zero executable code");
    expect(hdrMid).toContain("categories 5-7 of BIZ_CATALOGUE");
    // consumer must still read the binding. Cycle 101 moved one
    // BIZ_CATALOGUE consumer (renderBizCategories, inside the Z-D zone) to
    // connect-cards.js — head keeps 3, cards part carries 1: family total 4.
    const consumer = fs.readFileSync(path.join(ROOT, CONSUMER), "utf8");
    // Cycle 108: one of the three consumer mentions moved with the
    // generic-wizard family into connect-generic.js (renderGenericWizardAPI).
    // C120: one of the two head mentions moved into connect-render.js
    // (renderResolvedIntegrationRegistry sits inside zoneA). Family total 4.
    expect((consumer.match(/\bBIZ_CATALOGUE\b/g) || []).length).toBe(1);
    const render120 = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-render.js"), "utf8");
    expect((render120.match(/\bBIZ_CATALOGUE\b/g) || []).length).toBe(1);
    const generic = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-generic.js"), "utf8");
    expect((generic.match(/\bBIZ_CATALOGUE\b/g) || []).length).toBe(1);
    const cards = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-cards.js"), "utf8");
    expect((cards.match(/\bBIZ_CATALOGUE\b/g) || []).length).toBe(1);
  });

  it("G6: no drift-back — both spread seams exactly once, split categories absent from head", () => {
    // C703: two seams now, each exactly once.
    const seamMid = "      ...BIZ_CATALOGUE_CORE_MID,";
    const seamExt = "      ...BIZ_CATALOGUE_EXTENDED,";
    expect(headSrc.split(seamMid).length - 1).toBe(1);
    expect(headSrc.split(seamExt).length - 1).toBe(1);
    for (const cat of [...MID_CATS, ...TAIL_CATS]) {
      const re = new RegExp(`^          id: "${cat}",$`, "m");
      expect(re.test(headSrc)).toBe(false);
    }
    // C703: head keeps exactly the first 4 categories (was 7 pre-ratchet).
    const headCats = [...headSrc.matchAll(/^          id: "([^"]+)\",?$/gm)].map((m) => m[1]);
    expect(headCats).toEqual(HEAD_CATS);
  });

  it("G7: red line — all three files under 40,960B", () => {
    expect(fs.statSync(path.join(ROOT, HEADF)).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(path.join(ROOT, PART)).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(path.join(ROOT, PART_MID)).size).toBeLessThan(RED_LINE);
  });

  it("G8: closed-set declarations — head keeps _CASA_GATED + BIZ_CATALOGUE, each part adds exactly one, zero window riders", () => {
    const col0 = (src) => src.split("\n").filter((l) => /^(const|let|var|function|async function|class)\b/.test(l));
    // head: exactly one col-0 decl (_CASA_GATED) + the indented array decl
    expect(col0(headSrc)).toEqual(['const _CASA_GATED = new Set(["google-tasks"]);']);
    expect((headSrc.match(/^ {6}const BIZ_CATALOGUE = \[$/m) || []).length).toBe(1);
    // extended part: zero col-0 decls, exactly one indented array decl
    expect(col0(partSrc)).toEqual([]);
    expect((partSrc.match(/^ {6}const BIZ_CATALOGUE_EXTENDED = \[$/m) || []).length).toBe(1);
    // C703: mid part mirrors the extended part's closed set
    expect(col0(partMidSrc)).toEqual([]);
    expect((partMidSrc.match(/^ {6}const BIZ_CATALOGUE_CORE_MID = \[$/m) || []).length).toBe(1);
    // zero window.X assignments in any file (closed rider set)
    for (const src of [headSrc, partSrc, partMidSrc]) {
      expect(/^ *window\.[A-Za-z_]+ *=/m.test(src)).toBe(false);
    }
  });

  // C703: G9 upgraded to TWO-seam reassembly — replacing each spread seam
  // with its pinned zone rebuilds the original byte-for-byte.
  it("G9: reassembly — replacing BOTH spread seams with their pinned zones rebuilds the original byte-for-byte", () => {
    const seamMid = "      ...BIZ_CATALOGUE_CORE_MID,";
    const seamExt = "      ...BIZ_CATALOGUE_EXTENDED,";
    const headLines = headSrc.split("\n");
    const mi = headLines.indexOf(seamMid);
    const si = headLines.indexOf(seamExt);
    expect(mi).toBeGreaterThan(0);
    expect(si).toBeGreaterThan(mi);
    const rebuilt = [
      ...headLines.slice(0, mi),
      ...zoneMid().split("\n"),
      ...headLines.slice(mi + 1, si),
      ...zone().split("\n"),
      ...headLines.slice(si + 1),
    ].join("\n");
    expect(rebuilt).toBe(git(HEADF));
  });
});
