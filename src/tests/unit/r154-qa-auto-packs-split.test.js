/**
 * R154 - qa-auto-packs-2.js -> qa-auto-packs-3.js lineage guard (AME u252 seam-1)
 *
 * Contract: qa-auto-packs-2.js (882L, AUTO QA V7 + V10, itself a Cycle-22 byte-verbatim
 *           lift out of qa-behavioral-packs.js) carried a second monster well above the
 *           800L line. seam-1 lifts the AUTO QA V10 personality-matrix block
 *           (365 lines) into qa-auto-packs-3.js as an unmodified byte slice.
 *
 * Encoding note (this is the whole reason this guard reads latin1):
 *           qa-auto-packs-2.js already contained PRE-EXISTING CP1252-mangled UTF-8
 *           bytes (em-dashes and emoji in comments) before this split. That damage is
 *           historical and must be preserved byte-for-byte, NOT repaired and NOT
 *           amplified. Reading utf8 + writing back would have swapped every such byte
 *           for U+FFFD. So the zone is defined in latin1 space (1 byte <-> 1 char).
 *
 * Losslessness is not asserted by arithmetic here - G5 reassembles the raw host file
 *           plus the lifted zone, hashed against a surgery sha256 (DEBT1113).
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { createHash } = require("crypto");

const REPO = path.join(__dirname, "..", "..");
const P2 = path.join(REPO, "renderer/js/qa-auto-packs-2.js");
const P3 = path.join(REPO, "renderer/js/qa-auto-packs-3.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const LS = path.resolve(__dirname, "../../../lint-staged.config.js");

const NL = String.fromCharCode(10);
const MARK = NL + " */" + NL;

// pre-split base = origin/main at lane creation (u252 branch point)
const BASE = "7f89438561fe6558681759712e9c730fe006b586";

const HOST_SHA = "3ad2ff07d84795c5bce3380b897290c340af0503550ad16dced5aba28e21214e"; // DEBT (row 5.0 qa-auto-packs-2::20): re-pin after runAutoQAV7 CC 81-><=30 single-owner helper extraction. DEBT1115 history: #2935 sleep single-owner pass // re-pin 2026-12-08 (hygiene 2026-12-08: company / persona names in the V7 zone; prev 7863da69176b8dda9c61bc0962d4bb37486f98a4a1c9413c1bd705eef0c23329) // re-pin 2026-12-08 (hygiene 2026-12-08: company / persona names in the V7 zone; prev 400cd4e72d0e6e29c2ceaec5d966fd6ba74b982b201d167a972bfca3c3788fd1)
const LIFT_SHA = "20be1e213fcf34855346ec8202658794e50f982c1f3a909bb74f52d6f2d67e84"; // DEBT1115: same #2935 deref, p3 side // re-pin 2026-12-08 (hygiene 2026-12-08: persona name in the V10 zone; prev a32ea0b410f63019ec63af316865b1575d1a8addf5407ef02ba183f1468e6795) // re-pin 2026-12-08 (hygiene 2026-12-08: persona name in the V10 zone; prev 83ebb7c1148f0a164e1af5535e7f85387bbc46268445a14d00f2334d03833c92)
const HOST_LINES = 547; // DEBT (row 5.0): +65 after CC81-><=30 helper extraction (helpers block + slimmed runner); DEBT1115 history: -2
const LIFT_LINES = 348; // DEBT1115: -2 (#2935 sleep deref)
const HOST_FILE_LINES = 564; // DEBT (row 5.0): +65L after CC81-><=30 helper extraction; DEBT1115 history: -2L (#2935 deref); DEBT1114: -13L; DEBT1113: -3L
const PART_FILE_LINES = 355; // DEBT1115: -2L (#2935 sleep deref); DEBT1114 history: askYOY copy deleted -13L
const REASSEMBLY_SHA = "e080436ec7e77fc0da71db2af8c0b405f452cb839ac0923a4d0abded818e820a"; // DEBT (row 5.0): re-derived after CC81-><=30 helper extraction; DEBT1115: #2935 deref; DEBT1114: askYOY single-owner // re-pin 2026-12-08 (hygiene 2026-12-08: host + lifted part, both re-pinned above; prev 2fe21797901b2ae984681cc35f29b6cacaa368f1aed198d34a346daa5fcb1d6e) // re-pin 2026-12-08 (hygiene 2026-12-08: host + lifted part, both re-pinned above; prev b539e5ed21ba5e098c1e26361bd37a452acede4a0e54e7b505bc6b2accba21df)

const sha = (s) => createHash("sha256").update(Buffer.from(s, "latin1")).digest("hex");

function bodyOf(p) {
  const t = fs.readFileSync(p, "latin1");
  const at = t.indexOf(MARK);
  if (at < 0) throw new Error("header marker missing: " + p);
  const body = t.slice(at + MARK.length);
  if (body.slice(-1) !== NL) throw new Error("part must end with exactly one newline: " + p);
  return body.slice(0, -1);
}
function rawOf(p) {
  return fs.readFileSync(p, "latin1");
}
function preSplitBlob() {
  return execSync('git -C "' + REPO + '" cat-file blob ' + BASE + ":src/renderer/js/qa-auto-packs-2.js", {
    encoding: "latin1",
    maxBuffer: 32 * 1024 * 1024,
  });
}
function nonAsciiCount(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 126 || (c < 32 && c !== 9 && c !== 10 && c !== 13)) n++;
  }
  return n;
}

describe("R154 qa-auto-packs-2 -> -3 split lineage (AME u252 seam-1)", () => {
  const host = bodyOf(P2);
  const lift = bodyOf(P3);

  test("G1: pre-split base is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync('git -C "' + REPO + '" merge-base --is-ancestor ' + BASE + " HEAD", { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: both zones match their surgery-record sha256 and line counts", () => {
    expect(sha(host)).toBe(HOST_SHA);
    expect(sha(lift)).toBe(LIFT_SHA);
    expect(host.split(NL).length).toBe(HOST_LINES);
    expect(lift.split(NL).length).toBe(LIFT_LINES);
  });

  test("G3: V10 residue is gone from the host, V7 stays put", () => {
    expect(host).toContain("window.runAutoQAV7 =");
    expect(host).not.toContain("window.runAutoQAV10");
    // V10-only tokens must not linger anywhere in the host
    expect(host).not.toContain("PERSONALITY MATRIX");
    expect(host).not.toContain("_qaV10Copy");
    expect(host).not.toContain("qa-v10-overlay");
    expect(host).not.toContain("qa-v10-btn");
    // and the V7 zone must not have been dragged along by the lift
    expect(lift).not.toContain("window.runAutoQAV7");
    expect(lift).not.toContain("qa-v7-btn");
  });

  test("G4: lifted part carries the whole V10 behaviour contract", () => {
    expect(lift).toContain("window.runAutoQAV10 = async () =>");
    expect(lift).toContain("async function askAI(");
    expect(lift).toContain("async function setPersonality(");
    expect(lift).toContain("window._qaV10Copy");
    expect(lift).toContain("QUESTIONS");
    // W67 declared amendment travels with the code it guards. The warn-tag misnomer
    // (qa-auto-packs-2 inside a packs-3 file, copy-paste drift from the u252 split)
    // was retired via declared amendment DEBT1113-p3-warn-tag; containment now pins
    // the corrected tag.
    expect(lift).toContain("[renderer:qa-auto-packs-3:setPersonality]");
    expect(lift).toContain("await window.YOY.savePersonality(p)");
  });

  test("G5: reassembly content pin - raw host + shipped lift (DEBT1113)", () => {
    // byte-freeze retired to sha256 (r127 precedent); frozen->shipped amendment
    // mapping is verified by r28 G4 - single owner, not duplicated here.
    const rebuilt = rawOf(P2).slice(0, -1) + NL + lift + NL;
    expect(sha(rebuilt)).toBe(REASSEMBLY_SHA);
  });

  test("G6: wiring - defer chain, knip entry, lint-staged PINNED", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i2 = html.indexOf('src="js/qa-auto-packs-2.js"');
    const i3 = html.indexOf('src="js/qa-auto-packs-3.js"');
    const ih = html.indexOf('src="js/qa-behavioral-packs.js"');
    expect(i2).toBeGreaterThan(-1);
    expect(i3).toBeGreaterThan(i2);
    expect(ih).toBeGreaterThan(i3);

    const pkg = fs.readFileSync(PKG, "utf8");
    expect(pkg).toContain('"src/renderer/js/qa-auto-packs-2.js"');
    expect(pkg).toContain('"src/renderer/js/qa-auto-packs-3.js"');

    const ls = fs.readFileSync(LS, "utf8");
    expect(ls).toContain('"src/renderer/js/qa-auto-packs-2.js"');
    expect(ls).toContain('"src/renderer/js/qa-auto-packs-3.js"');
  });

  test("G7: geometry + encoding conservation + both files parse", () => {
    const p2raw = rawOf(P2);
    const p3raw = rawOf(P3);
    expect(p2raw.split(NL).length).toBe(HOST_FILE_LINES);
    expect(p3raw.split(NL).length).toBe(PART_FILE_LINES);
    expect(p2raw.split(NL).length).toBeLessThanOrEqual(800);
    expect(p3raw.split(NL).length).toBeLessThanOrEqual(800);

    // no BOM, and no NEW encoding damage introduced by the split
    expect(p2raw.charCodeAt(0)).not.toBe(65279);
    expect(p3raw.charCodeAt(0)).not.toBe(65279);
    const base = preSplitBlob();
    // DEBT1113 p3: 4 real ellipsis literals became \u2026 escapes inside trunc(),
    // so p3 carries 12 fewer high bytes (4 sites x 3 UTF-8 bytes each). The drop is
    // itself pinned here; any other encoding drift still fails.
    // DEBT (row 5.0): the -12 (p3 trunc() escapes) no longer describes the
    // family total. The CC81-><=30 helper extraction moved two duplicated
    // ellipsis truncations into ONE _qaV7Clip owner (-3 high bytes) and added
    // non-ASCII only inside its own comment decoration (+33). The leftover
    // delta is re-pinned as an EXACT count, so any further drift still fails.
    // Verified at re-pin: emoji literal counts are byte-identical to HEAD and
    // no CP1252 mojibake signature (U+00C2 / U+20AC) appears anywhere.
    expect(nonAsciiCount(p2raw) + nonAsciiCount(p3raw)).toBe(nonAsciiCount(base) + 18);

    // the lifted zone must still be carrying its historical high bytes
    expect(nonAsciiCount(lift)).toBeGreaterThan(0);

    for (const p of [P2, P3]) {
      expect(() => execSync("node --check " + JSON.stringify(p), { stdio: "ignore" })).not.toThrow();
    }
  });
});
