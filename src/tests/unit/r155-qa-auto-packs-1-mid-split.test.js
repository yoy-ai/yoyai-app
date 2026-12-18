/**
 * r155-qa-auto-packs-1-mid-split.test.js — u253 seam ratchet (AME Cycle C726)
 *
 * Pins the qa-auto-packs-1.js mid-split: V5 (host) + V6 (new qa-auto-packs-1-mid.js).
 * Lineage pin 6262aef82678cbe242415e458af101008b2313ca = pre-split commit. All gates run from real file bytes.
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { bodyAfterHeader } = require("../helpers/split-zone.js");
const { createHash } = require("crypto");

const NL = String.fromCharCode(10);
const REPO = path.join(__dirname, "..", "..");
const PIN = "6262aef82678cbe242415e458af101008b2313ca";
const P1 = path.join(REPO, "renderer/js/qa-auto-packs-1.js");
const P1M = path.join(REPO, "renderer/js/qa-auto-packs-1-mid.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PRE_SHA = "a3b2bfee1563cea3d12d42681e052eb6ac2b06a653faf3b0a273ed27e87815ca"; // full qa-auto-packs-1.js at PIN
const PRE_BYTES = 29675;
const HOST_SHA = "fa41867a9603f6b42635986413dad4cffe26d77d90f072191c1b81a574566582";
const HOST_SHA_NOW = "9b918e90dc27baa90a059a11d93c5b0308437032a3782186333f71c0acc02577"; // DEBT (row 5.0 qa-auto-packs-1::20): re-pin after runAutoQAV5 CC 57 single-owner extraction (thin runner + _qaV5* owners, #3660 V6 / P2 V7 same move); byte-verbatim pin replaced by content sha256 (u253b / r127 G1 precedent, already applied to P1M/P2); HOST_SHA above stays as the pre-surgery surgery-record pin checked in G4 // re-pin 2026-12-08 (hygiene 2026-12-08: company names + Who-made-you check in the V5 zone; prev f9dd16cc4843c6d9c3e3b6eb7e24d758dcb5ae0dc30158f103cd06d002082e3f)
const MID_SHA = "8669fd466ea971c0ef3e6e2995388f004169d694bcdee3dc05c391c25419dab2";
// u253b (2026-11-13): mid zone content sha AFTER the debt pass (dup pct/colour
// ternaries → pctOf/colOf owners; flatMap identity-filter → section.steps; header
// scar compressed). Byte-verbatim G5/G6 pins for P1M superseded by this content
// pin (r127 G1 / r149 G1 precedent); host P1 keeps byte-verbatim everywhere.
// DEBT1114: askYOY hoisted to mid-file top level (single owner for V6+V7 callers), same-commit re-pin (u253b precedent).
const MID_SHA_NOW = "189b68860f4fa2cde7d57a91c788facbbab8083aceb869e2f75a16e3647f5908"; // DEBT1116: re-pin after row-5.0 CC61 single-owner extraction (runAutoQAV6 -> thin runner + _qaV6* owners; #3660 move); DEBT1115 history: sleep hoist; DEBT1114 history: askYOY hoist // re-pin 2026-12-08 (hygiene 2026-12-08: company names + Who-made-you check in the V6 zone; prev c5643425b564d1e56d70ed960f0d489a5a53cc61987dfe4e2165e57487a14a8f)

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex"); // utf8 — matches python-baseline + r28 convention

function pinnedPart() {
  return execSync('git -C "' + REPO + '" show ' + PIN + ":src/renderer/js/qa-auto-packs-1.js", {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

describe("R155 qa-auto-packs-1 mid-split lineage (C726 u253 seam)", () => {
  const pre = pinnedPart();
  const marker = "\n */\n";
  const preZone = pre.slice(pre.indexOf(marker) + marker.length).replace(/\n$/, "");
  const preHeader = pre.slice(0, pre.indexOf(marker) + marker.length);
  const z1l = preZone.split(NL);
  const v6s = z1l.findIndex((l) => l.indexOf(" AUTO QA V6 ") > 0);
  const v5Zone = z1l.slice(0, v6s).join(NL);
  const v6Zone = z1l.slice(v6s).join(NL);

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync('git -C "' + REPO + '" merge-base --is-ancestor ' + PIN + " HEAD");
    } catch (e) {
      code = e.status;
    }
    expect(code).toBe(0);
  });

  test("G2: pin's full qa-auto-packs-1.js matches pre-surgery sha256 + size", () => {
    expect(sha(pre)).toBe(PRE_SHA);
    expect(Buffer.byteLength(pre, "utf8")).toBe(PRE_BYTES);
  });

  test("G3: seam anchors found exactly once, V6 starts the mid zone", () => {
    expect(v6s).toBeGreaterThan(0);
    expect(z1l.filter((l) => l.indexOf(" AUTO QA V6 ") > 0).length).toBe(1);
    expect(z1l.filter((l) => l.indexOf(" END AUTO QA V5 ") > 0).length).toBe(1);
    expect(z1l[v6s - 1]).toBe(""); // blank separator stays with host
    expect(v6Zone).toContain("window.runAutoQAV6 =");
    expect(v5Zone).toContain("window.runAutoQAV5 =");
    expect(v5Zone).not.toContain("window.runAutoQAV6 =");
  });

  test("G4: host zone + mid zone match surgery-record sha256", () => {
    expect(sha(v5Zone)).toBe(HOST_SHA);
    expect(sha(v6Zone)).toBe(MID_SHA);
  });

  test("G5: host content-sha256 + mid content-sha256; both keep their published entrypoint", () => {
    // DEBT (row 5.0 qa-auto-packs-1::20): host zone amended — runAutoQAV5 CC 57
    // collapsed into thin runner + _qaV5* single owners (verbatim ternary chains
    // relocated). Byte-verbatim pin replaced by content sha256 (u253b / r127 G1
    // precedent, same move as P1M/P2). Lineage zone still containment-checked
    // by G3/G4 on the pinned side.
    expect(sha(bodyAfterHeader(P1))).toBe(HOST_SHA_NOW); // DEBT row 5.0: content pin, not verbatim
    expect(bodyAfterHeader(P1)).toContain("window.runAutoQAV5 =");
    expect(v5Zone).toContain("window.runAutoQAV5 =");
    expect(sha(bodyAfterHeader(P1M))).toBe(MID_SHA_NOW); // u253b: content pin, not verbatim
    expect(bodyAfterHeader(P1M)).toContain("window.runAutoQAV6 =");
  });

  test("G6: shipped mid file is exactly header + single newline-terminated zone", () => {
    const host = fs.readFileSync(P1, "utf8");
    const mid = fs.readFileSync(P1M, "utf8");
    const midHeader = mid.slice(0, mid.indexOf(marker) + marker.length);
    const rebuilt = preHeader + v5Zone + NL + v6Zone + NL;
    expect(rebuilt).toBe(pre); // lossless by construction
    const hostHeader = host.slice(0, host.indexOf(marker) + marker.length);
    expect(hostHeader + bodyAfterHeader(P1) + NL).toBe(host); // host = its own header + body (content-pinned in G5), single trailing newline
    // mid = new header + zone + newline (zone content pinned by sha256 in G5)
    expect(midHeader + bodyAfterHeader(P1M) + NL).toBe(mid);
  });

  test("G7: index.html defer chain — packs-1 < packs-1-mid < packs-2 < packs-3 < behavioral", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('src="js/qa-auto-packs-1.js"');
    const i1m = html.indexOf('src="js/qa-auto-packs-1-mid.js"');
    const i2 = html.indexOf('src="js/qa-auto-packs-2.js"');
    const i3 = html.indexOf('src="js/qa-auto-packs-3.js"');
    const ih = html.indexOf('src="js/qa-behavioral-packs.js"');
    expect(i1).toBeGreaterThan(-1);
    expect(i1m).toBeGreaterThan(i1);
    expect(i2).toBeGreaterThan(i1m);
    expect(i3).toBeGreaterThan(i2);
    expect(ih).toBeGreaterThan(i3);
  });

  test("G8: package.json bundles all four qa-auto family files", () => {
    const pkg = fs.readFileSync(PKG, "utf8");
    for (const f of ["qa-auto-packs-1.js", "qa-auto-packs-1-mid.js", "qa-auto-packs-2.js", "qa-auto-packs-3.js"]) {
      expect(pkg).toContain('"src/renderer/js/' + f + '"');
    }
  });
});
