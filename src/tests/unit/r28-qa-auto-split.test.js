/**
 * R28 — qa-behavioral-packs.js AUTO QA family split lineage guard (AME Cycle 22)
 * 契約: qa-behavioral-packs.js 原檔（pinned commit 44fc07639e57 = pre-split base）
 *       lines 329-1050（AUTO QA V5+V6）係 qa-auto-packs-1.js 檔頭註釋之後嘅
 *       byte-verbatim 區段；lines 1051-1905（AUTO QA V7+V10）同構落
 *       qa-auto-packs-2.js。head 原位刪除兩個區段（無 seam 回注 —
 *       window.runAutoQAV* 係 col-0 自發佈指派，唔依賴 head 嘅 typeof-guard
 *       riders；riders 淨係掂 V1/V2/V3 memory packs，全部留 head）。
 * 幾何: 中段家族抽取（middle-cut，Cycle 13/14/21 同族）。雙 part 係因為
 *       單 part（65KB）會留喺 megafile 紅線（44KB）之上。
 * 跨檔語義: 三檔都係 defer classic script，part 標籤排 head 標籤之前
 *       （index.html load-order load-bearing）。part 消費嘅外部符號
 *       （_qaEsc@head、showToast/currentSessionId@index-inline-1、
 *       window.YOY@preload、window._writeClipboard）全部 call-time 取值 —
 *       原檔 tag 本身就排 ui-utilities 之前，相對次序不變。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA + zone sha256。
 * 制度（Cycle 19 起）: 所有 SHA 由 git rev-parse 於手術時 runtime-derive。
 */
const { execSync } = require("child_process");
const { pinnedSource } = require("./helpers/lineage-common");
const fs = require("fs");
const path = require("path");
const { bodyAfterHeader } = require("../helpers/split-zone.js");
const { createHash } = require("crypto");
const { applyAmendments } = require("./_lineage-amendments");
const { AMENDMENTS: PART_AMENDMENTS } = require("./_amendment-w67-qa-auto");
const { AMENDMENTS: QAASK_AMENDMENTS } = require("./_amendment-qa-ask-owner");
// [2026-12-08 hygiene] customer company names in four QA prompts -> fictional companies (declared amendments)
const { AMENDMENTS: HYGIENE_AMENDMENTS } = require("./_amendment-hygiene-qa-names");
const NL = String.fromCharCode(10); // u252: keeps this guard backslash-free like the driver scripts

const REPO = path.join(__dirname, "..", "..");
const HEAD_FILE = path.join(REPO, "renderer/js/qa-behavioral-packs.js");
const P1 = path.join(REPO, "renderer/js/qa-auto-packs-1.js");
const P2 = path.join(REPO, "renderer/js/qa-auto-packs-2.js");
const P3 = path.join(REPO, "renderer/js/qa-auto-packs-3.js"); // u252 seam-1 (AUTO QA V10)
const P1M = path.join(REPO, "renderer/js/qa-auto-packs-1-mid.js"); // u253 seam (AUTO QA V6)
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "44fc07639e570fda280a97017fe8b90aaf169123"; // pre-split base (runtime-derived at surgery)
const BLOB_PIN = "d97b84f002e95f9823d3276547a366391355ab91"; // qa-behavioral-packs.js blob at base
const Z1_SHA = "8e117a7bf8a270ddded73fb636bc229b46cbeed960e1a5bca22d8effb6153400"; // sha256 pinned L329-1050
const P1_SHA_NOW = "9b918e90dc27baa90a059a11d93c5b0308437032a3782186333f71c0acc02577"; // DEBT (row 5.0 qa-auto-packs-1::20): re-pin after runAutoQAV5 CC 57 single-owner extraction (thin runner + _qaV5* owners; #3660 V6 / P2 V7 same move); content sha256 replaces the byte-verbatim pin (u253b / r127 G1 precedent, same move as P1M above) // re-pin 2026-12-08 (hygiene 2026-12-08: same value as r155 HOST_SHA_NOW; prev f9dd16cc4843c6d9c3e3b6eb7e24d758dcb5ae0dc30158f103cd06d002082e3f)
const Z2_SHA = "5cb2b3121bde47899e9def2d774595a28f4ce98f36f1564a16a178dc389f51b2"; // sha256 pinned L1051-1905
const P1M_SHA_NOW = "189b68860f4fa2cde7d57a91c788facbbab8083aceb869e2f75a16e3647f5908"; // DEBT1116: re-pin after row-5.0 CC61 single-owner extraction (runAutoQAV6 -> thin runner + _qaV6* owners; #3660 move); DEBT1115 history: sleep hoist; DEBT1114 history: askYOY hoist; u253b precedent // re-pin 2026-12-08 (hygiene 2026-12-08: same value as r155 MID_SHA_NOW; prev c5643425b564d1e56d70ed960f0d489a5a53cc61987dfe4e2165e57487a14a8f)
const P2_SHA_NOW = "3ad2ff07d84795c5bce3380b897290c340af0503550ad16dced5aba28e21214e"; // DEBT (row 5.0 qa-auto-packs-2::20): runAutoQAV7 CC 81-><=30 single-owner helper extraction; content sha256 replaces the byte-verbatim pin (u253b / r127 G1 precedent, same move already used for P1M above) // re-pin 2026-12-08 (hygiene 2026-12-08: same value as r154 HOST_SHA; prev 7863da69176b8dda9c61bc0962d4bb37486f98a4a1c9413c1bd705eef0c23329) // re-pin 2026-12-08 (hygiene 2026-12-08: same value as r154 HOST_SHA; prev 400cd4e72d0e6e29c2ceaec5d966fd6ba74b982b201d167a972bfca3c3788fd1)

const Z1_START = 329; // 1-based: banner comment of AUTO QA V5
const Z1_END = 1050; // blank line after V6 closing brace
const Z2_START = 1051; // banner comment of AUTO QA V7
const Z2_END = 1905; // END AUTO QA V10 banner

function zoneOf(pinned, from, to) {
  const lines = pinned.split("\n");
  return lines.slice(from - 1, to).join("\n");
}

/** part 檔結構：header（以 newline-star-slash-newline 收尾嘅 block comment）+ zone + 單結尾 newline */

describe("R28 qa-auto split lineage (Cycle 22)", () => {
  const pinned = pinnedSource(REPO, PIN, "src/renderer/js/qa-behavioral-packs.js");
  const z1 = zoneOf(pinned, Z1_START, Z1_END);
  const z2 = zoneOf(pinned, Z2_START, Z2_END);
  const head = fs.readFileSync(HEAD_FILE, "utf8");

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync('git -C "' + REPO + '" merge-base --is-ancestor ' + PIN + " HEAD", { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: pinned blob sha matches BLOB_PIN (self-check of this guard's own pin)", () => {
    const blob = execSync('git -C "' + REPO + '" rev-parse ' + PIN + ":src/renderer/js/qa-behavioral-packs.js")
      .toString()
      .trim();
    expect(blob).toBe(BLOB_PIN);
  });

  test("G3: both zones sha256 match surgery record", () => {
    expect(createHash("sha256").update(z1).digest("hex")).toBe(Z1_SHA);
    expect(createHash("sha256").update(z2).digest("hex")).toBe(Z2_SHA);
  });

  test("G4: parts are exactly header + verbatim zone + newline", () => {
    // u253 seam: Z1 now spans TWO parts - V5 stays in P1, V6 moved to P1-mid.
    // Split on ASCII banner anchors only (same rationale as the u252 Z2 seam).
    const z1l = z1.split(NL);
    const v5e = z1l.findIndex((l) => l.indexOf(" END AUTO QA V5 ") > 0);
    const v6s = z1l.findIndex((l) => l.indexOf(" AUTO QA V6 ") > 0);
    expect(v5e).toBeGreaterThan(0);
    expect(v6s).toBe(v5e + 2); // one blank separator line, kept with the host
    const v5Zone = z1l.slice(0, v6s).join(NL);
    const v6Zone = z1l.slice(v6s).join(NL);
    expect(v5Zone + NL + v6Zone).toBe(z1); // partition is lossless
    // DEBT (row 5.0): P1 body is no longer byte-verbatim to the pinned Z1 V5
    // zone — runAutoQAV5 CC 57 single-owner helper extraction re-pinned it as
    // a content sha256 (u253b / r127 G1 precedent, already applied to
    // P1M/P2 above). The lossless partition of the PINNED side is still
    // asserted on the line above, so Z1 lineage provenance is unchanged.
    expect(createHash("sha256").update(bodyAfterHeader(P1), "utf8").digest("hex")).toBe(P1_SHA_NOW);
    expect(bodyAfterHeader(P1)).toContain("window.runAutoQAV5 =");
    // u253b (2026-11-13): mid zone amended — duplicated pct/colour ternaries collapsed
    // into pctOf/colOf single owners; sections.flatMap identity-filter → section.steps.
    // Byte-verbatim pin for P1M replaced by content sha256 (r127 G1 / r149 G1
    // precedent). Host P1 keeps its byte-verbatim pin above. Lineage zone still
    // containment-checked below.
    expect(createHash("sha256").update(bodyAfterHeader(P1M), "utf8").digest("hex")).toBe(P1M_SHA_NOW);
    expect(bodyAfterHeader(P1M)).toContain("window.runAutoQAV6 =");
    expect(v6Zone).toContain("window.runAutoQAV6 =");
    expect(v5Zone).not.toContain("window.runAutoQAV6 =");
    // W67: one declared amendment to Z2 (qa-auto-packs-2.js setPersonality guard).
    const amendedZ2 = applyAmendments(z2, PART_AMENDMENTS);
    expect(amendedZ2.errors).toEqual([]);
    expect(amendedZ2.applied.length).toBe(PART_AMENDMENTS.length);
    // u252 seam-1: Z2 now spans TWO parts - V7 stays in P2, V10 moved to P3.
    // Split on ASCII banner anchors only: the banner lines themselves carry
    // pre-existing CP1252 mojibake, so slicing by line index is the safe move.
    const z2l = amendedZ2.text.split(NL);
    const v7e = z2l.findIndex((l) => l.indexOf(" END AUTO QA V7 ") > 0);
    const v10s = z2l.findIndex((l) => l.indexOf(" AUTO QA V10 ") > 0);
    expect(v7e).toBeGreaterThan(0);
    expect(v10s).toBe(v7e + 2); // one blank separator line, kept with the host
    const hostZone = z2l.slice(0, v10s).join(NL);
    const v10Zone = z2l.slice(v10s).join(NL);
    expect(hostZone + NL + v10Zone).toBe(amendedZ2.text); // partition is lossless
    // DEBT (row 5.0): P2 body is no longer byte-verbatim to the pinned Z2 host
    // zone — runAutoQAV7 CC 81-><=30 single-owner helper extraction re-pinned
    // it as a content sha256 (u253b / r127 G1 precedent, already applied to
    // P1M above). The lossless partition of the PINNED side is still asserted
    // on the line above, so Z2 lineage provenance is unchanged.
    expect(createHash("sha256").update(bodyAfterHeader(P2)).digest("hex")).toBe(P2_SHA_NOW);
    expect(bodyAfterHeader(P2)).toContain("window.runAutoQAV7 =");
    expect(bodyAfterHeader(P3)).toBe(v10Zone);
    expect(v10Zone).toContain("window.runAutoQAV10 =");
    expect(hostZone).not.toContain("window.runAutoQAV10 =");
    // family self-publication landed in the right parts
    expect(z1).toContain("window.runAutoQAV5 =");
    expect(z1).toContain("window.runAutoQAV6 =");
    expect(z2).toContain("window.runAutoQAV7 =");
    expect(z2).toContain("window.runAutoQAV10 =");
  });

  test("G5: head lossless — head === pinned with both zone line-ranges removed verbatim", () => {
    const lines = pinned.split("\n");
    if (lines[lines.length - 1] !== "") throw new Error("pinned must end with newline");
    const kept = [...lines.slice(0, Z1_START - 1), ...lines.slice(Z2_END, lines.length - 1)];
    // [amendments 2026-11-19] 3023bdd31 folded the V2/V3 `ask` twins (kept head
    // segment, zone line-ranges unaffected) to single owner `_qaAsk` but landed
    // without re-anchoring this pin — same shape as #4127 -> #4129. Declared
    // amendments (W61 route) keep the pin hard: any future UNDECLARED head edit
    // still fails here exactly as before.
    const amended = applyAmendments(kept.join("\n") + "\n", [...QAASK_AMENDMENTS, ...HYGIENE_AMENDMENTS]);
    expect(amended.errors).toEqual([]);
    expect(amended.applied.length).toBe(QAASK_AMENDMENTS.length + HYGIENE_AMENDMENTS.length);
    expect(head).toBe(amended.text);
  });

  test("G6: index.html defer chain — qa-auto-packs-1 < qa-auto-packs-2 < qa-behavioral-packs", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('src="js/qa-auto-packs-1.js"');
    const i2 = html.indexOf('src="js/qa-auto-packs-2.js"');
    const i3 = html.indexOf('src="js/qa-auto-packs-3.js"');
    const ih = html.indexOf('src="js/qa-behavioral-packs.js"');
    expect(i1).toBeGreaterThan(-1);
    const i1m = html.indexOf('src="js/qa-auto-packs-1-mid.js"');
    expect(i1m).toBeGreaterThan(i1);
    expect(i2).toBeGreaterThan(i1m);
    expect(i3).toBeGreaterThan(i2);
    expect(ih).toBeGreaterThan(i3);
  });

  test("G7: knip registers both part files as entries", () => {
    const pkg = fs.readFileSync(PKG, "utf8");
    expect(pkg).toContain('"src/renderer/js/qa-auto-packs-1.js"');
    expect(pkg).toContain('"src/renderer/js/qa-auto-packs-1-mid.js"');
    expect(pkg).toContain('"src/renderer/js/qa-auto-packs-2.js"');
    expect(pkg).toContain('"src/renderer/js/qa-auto-packs-3.js"');
  });

  test("G8: family moved whole — runAutoQAV* absent from head, V1/V2/V3 runners + riders stay in head", () => {
    expect(head).not.toContain("runAutoQAV5");
    expect(head).not.toContain("runAutoQAV6");
    expect(head).not.toContain("runAutoQAV7");
    expect(head).not.toContain("runAutoQAV10");
    expect(head).toContain("async function runMemoryBehavioralPackV1");
    expect(head).toContain("async function runMemoryBehavioralPackV2");
    expect(head).toContain("async function runMemoryBehavioralPackV3");
    expect(head).toContain("window.runMemoryBehavioralPackV3 =");
    expect(head).toContain("window.setPersonality =");
    expect(head).toContain("function _qaEsc"); // shared helper stays with head family
  });
});
