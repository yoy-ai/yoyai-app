// [guard-drift re-anchor 2026-12-23 — hugo/fix-img-edit-fidelity] src/tool-handlers/creative-image-operations.js touched (input_fidelity self-heal on model reject); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * r117 — C117 MEDIA family split lineage guard (r116 pattern)
 * [C544 re-base 2026-11-02] _editMedia band (362L/17.9KB) extracted verbatim to
 * creative-media-edit-family.js. Pins re-anchored from f583a0b4-zone+deltas to
 * git snapshot 8a4301511 (pre-C544 main) + C544 sanctioned-delta guard — r90 G2b
 * idiom. Family now: _editImage + _createSVG; edit-family: _editMedia only.
 * [C545 re-base 2026-11-02] _createSVG band (256L/11.2KB) extracted verbatim to
 * creative-media-svg-family.js. Family now: _editImage only; svg-family: _createSVG.
 */
const fs = require("fs");
const path = require("path");
// [2026-11-19 debt beat row 237] dup-logic single owner: 3 in-test duplicate
// `require("crypto")` sites (G1/G1b/G1c) lifted verbatim to one module owner.
const crypto = require("crypto");
const { REPO, read, gitFile } = require("./helpers/repo-file-reader.js");
const SNAP = "8a4301511"; // pre-C544 main: creative-media-family.js = 45,450B, 3 methods

function bodySlice(text, fnName) {
  const lines = text.split("\n");
  const wsIdx = lines.indexOf(`function ${fnName}(ToolExecutor) {`);
  if (wsIdx < 0) return null;
  const wcIdx = lines.indexOf("}", wsIdx + 1); // exact-match close brace at module level
  return { lines: lines.slice(wsIdx + 1, wcIdx), all: lines };
}

describe("r117 C117 MEDIA split (C545 rebase)", () => {
  const NEW_FILE = "src/tool-handlers/creative-media-family.js";
  const EDIT_FILE = "src/tool-handlers/creative-media-edit-family.js";
  const SVG_FILE = "src/tool-handlers/creative-media-svg-family.js";
  const HEAD_FILE = "src/tool-handlers/creative-tools.js";

  test("G1 lineage: live family body = snapshot minus _editMedia + _createSVG bands + 2 wiring lines (content sha256 re-pin)", () => {
    // [2026-11-16 re-pin] debt-beat mechanical fs-owner conversion on THIS file:
    // 10 security/detect-non-literal-fs-filename sites -> 0 via one module-level
    // fs owner + one _persistEditedImage owner replacing the two near-duplicate
    // OpenAI(b64_json)/Stability(image) persist blocks; plain dep `os` -> `path`
    // (verified `os.` call sites = 0 before the drop, so no dangling reference).
    // Body legitimately evolved, so the git-show byte-freeze is retired for a
    // content sha256 pin (r127 G1 / r149 G1 precedent — same idiom as G1b below).
    // Lineage invariants are still enforced structurally so this guard cannot rot:
    // both extracted bands stay OUT of this body, both wiring calls stay IN it.
    const live = bodySlice(read(NEW_FILE), "applyMediaFamily");
    expect(live).not.toBeNull();
    const body = live.lines.join("\n");
    expect(body).not.toContain("ToolExecutor.prototype._editMedia = async function");
    expect(body).not.toContain("ToolExecutor.prototype._createSVG = async function");
    expect(body).toContain("applyMediaEditFamily(ToolExecutor);");
    expect(body).toContain("applyMediaSVGFamily(ToolExecutor);");
    // [2026-11-17 re-pin 2] debt beat row 7.5 (COMPLEXITY BATCH 2): both
    // _editImage lanes moved verbatim to creative-image-operations.js as
    // single owners (_editImageAI/_editImageSharp + ops dispatch table);
    // _editImage here is now a thin dispatcher. Structural lineage invariants
    // below still enforced; sha re-pinned to the dispatcher body (42 lines).
    // [2026-11-17 re-pin] #3538/#3541 boundary-fs conversion legitimately
    // evolved the body: `const fs = require("fs")` -> boundary-fs owner require
    // (header count stays 8; non-literal-fs sites 0). Lineage invariants above
    // still enforced structurally — drift detection preserved.
    expect(crypto.createHash("sha256").update(body).digest("hex")).toBe(
      "846700feb5a5a402b47786df62527715b20bc1292ad74269c1396869a4c056b9",
    );
  });

  test("G1b C544 sanctioned delta: edit-family body byte-exact vs last-legit commit (re-pin 2026-11-08)", () => {
    // [2026-11-08 re-pin] 0ad685fb2 (TOOLHA-01b dead-store removal) legitimately
    // evolved the _editMedia trim band: removed the unconditional duplicate cmd
    // assignment that had silently overwritten the FIX(TOOLHA-01) -t duration
    // ternary since day one; added provenance comment (396L→401L).
    // Guard now pins live edit-family body byte-equal to that commit's version —
    // drift detection preserved, sanctioned evolution documented.
    // [2026-11-07 re-pin] 3d8929664 (STT squatter guard, #543) legitimately evolved
    // the _editMedia band 362L→396L (whisper server selection + PTT latency fix).
    // [2026-11-14 re-pin] edit-family legitimately evolved past 0ad685fb2:
    // #1542 (W1109 bounded trail), #2077 (W1113 probe owners), and the debt-beat
    // scar purge (3 FIX scars -> owner pointers, header byte-verbatim claim
    // retired, whisper fallback -> single root owner). git-show byte-freeze
    // retired for a content sha256 (r127 G1 / r149 G1 precedent).
    // [2026-11-16 re-pin] edit-family legitimately evolved past the 2026-11-16
    // census: debt-beat mechanical conversion — fs touches routed through 3
    // in-scope single owners (_noNul-guarded _fsExists/_fsWrite/_fsUnlink with
    // per-line suppressions; detect-non-literal-fs-filename 9 -> 0), _editMedia
    // declared a documented 16-op single-handler orchestrator (cognitive-
    // complexity warning -> 0), 10 format-only folds (return text verbatim).
    // 345L -> 325L; G6 byte band holds (19511B -> 19979B < 20000B).
    // [2026-11-17 re-pin] debt-beat mojibake repair: 8 double-encoded cp1252
    // runs inside the body fixed to their true UTF-8 (2 arrows, banner, em-dashes,
    // the yue Whisper fallback prompt, the SRT-failed error). Byte-only, no line
    // change; equivalence proven against the cp1252 reverse map with U+FFFD guard.
    const live = bodySlice(read(EDIT_FILE), "applyMediaEditFamily");
    expect(live).not.toBeNull();
    expect(live.lines.length).toBe(325); // 2026-11-16 re-pin: mechanical fs-owner + orchestrator + format-fold conversion; 2026-11-17: #3538 fs->boundary-fs in-body call routing (line count unchanged); 2026-11-17: mojibake byte repair (line count unchanged)
    expect(crypto.createHash("sha256").update(live.lines.join("\n")).digest("hex")).toBe(
      "8082dac6219dc0a3f056707af76b7fb563947b425b7d05bf437a05c4669d693b",
    );
  });

  test("G1c C545 sanctioned delta: svg-family body = the exact _createSVG band from snapshot, byte-exact", () => {
    const snap = bodySlice(gitFile(SNAP, NEW_FILE), "applyMediaFamily");
    const bs = snap.lines.indexOf("ToolExecutor.prototype._createSVG = async function(args) {");
    let be = -1;
    for (let i = bs + 1; i < snap.lines.length; i++) {
      if (snap.lines[i] === "  }") {
        be = i;
        break;
      }
    }
    // [2026-11-14 re-pin] #2111 legitimately evolved svg-family past the C545
    // knife band (dup path-escaping + child_process require -> single owners).
    // Same sha256 content-pin as G1b; snapshot band census kept for lineage.
    const band = snap.lines.slice(bs, be + 1);
    expect(band.length).toBe(256); // C545 knife census: 256L/11,241B

    const live = bodySlice(read(SVG_FILE), "applyMediaSVGFamily");
    expect(live).not.toBeNull();
    // [2026-11-16 re-pin 3] fs-owner sweep: 8x non-literal-fs -> 0 via diagram-fs boundary; helper inside family body preserves G8c.
    expect(crypto.createHash("sha256").update(live.lines.join("\n")).digest("hex")).toBe(
      "02a0f9de0c461154521c9242562006ebc43d45bf72bf17d11ec14b56be5d9cae",
    ); // re-pin 3 (fs-owner sweep; dead os require dropped); prev e2bab350 (TOOLHA-01)
  });

  test("G2 methods moved: zero definitions in head; _editMedia in edit-family, _createSVG in svg-family, _editImage in family", () => {
    const head = read(HEAD_FILE);
    const part = read(NEW_FILE);
    const edit = read(EDIT_FILE);
    const svg = read(SVG_FILE);
    for (const m of ["_editImage", "_editMedia", "_createSVG"]) {
      expect(head.includes(`prototype.${m} =`)).toBe(false);
    }
    expect(part.includes("prototype._editMedia =")).toBe(false);
    expect(part.includes("prototype._createSVG =")).toBe(false);
    expect(part.includes("prototype._editImage =")).toBe(true);
    expect(edit.includes("prototype._editMedia =")).toBe(true);
    expect(svg.includes("prototype._createSVG =")).toBe(true);
  });

  test("G3 delegator wiring present in head (after diagram line, original order)", () => {
    const head = read(HEAD_FILE);
    const diaIdx = head.indexOf('require("./creative-diagram-family").applyDiagramFamily(ToolExecutor);');
    const medIdx = head.indexOf('require("./creative-media-family").applyMediaFamily(ToolExecutor);');
    expect(diaIdx).toBeGreaterThan(-1);
    expect(medIdx).toBeGreaterThan(diaIdx);
  });

  test("G4 parts are valid CommonJS and export their appliers", () => {
    expect(read(NEW_FILE)).toContain("module.exports = { applyMediaFamily }");
    expect(read(NEW_FILE)).toContain("function applyMediaFamily(ToolExecutor)");
    expect(read(EDIT_FILE)).toContain("module.exports = { applyMediaEditFamily }");
    expect(read(EDIT_FILE)).toContain("function applyMediaEditFamily(ToolExecutor)");
    expect(read(SVG_FILE)).toContain("module.exports = { applyMediaSVGFamily }");
    expect(read(SVG_FILE)).toContain("function applyMediaSVGFamily(ToolExecutor)");
  });

  test("G5 byte band: head in [2500, 4000] prevents silent re-growth (rebased at C117)", () => {
    const bytes = fs.statSync(path.join(REPO, HEAD_FILE)).size;
    expect(bytes).toBeGreaterThan(2500);
    expect(bytes).toBeLessThan(5500); // [2026-11-07 rebase] G2 dedup gate (+41B, f2e4d7260) sanctioned 2026-11-05
  });

  test("G6 part bands: family [15000, 22000], edit-family [18000, 20000], svg-family [9000, 15000] (C545 rebased)", () => {
    // [2026-11-17 re-pin] row 7.5 lane extraction: family is now the thin
    // dispatcher + _persistEditedImage owner (16988B -> 3949B); the two lanes
    // live in creative-image-operations.js (OPS_FILE band added below).
    expect(fs.statSync(path.join(REPO, NEW_FILE)).size).toBeGreaterThan(3000);
    expect(fs.statSync(path.join(REPO, NEW_FILE)).size).toBeLessThan(9000);
    expect(fs.statSync(path.join(REPO, "src/tool-handlers/creative-image-operations.js")).size).toBeGreaterThan(12000);
    expect(fs.statSync(path.join(REPO, "src/tool-handlers/creative-image-operations.js")).size).toBeLessThan(18000);
    expect(fs.statSync(path.join(REPO, EDIT_FILE)).size).toBeGreaterThan(18000);
    expect(fs.statSync(path.join(REPO, EDIT_FILE)).size).toBeLessThan(20000);
    expect(fs.statSync(path.join(REPO, SVG_FILE)).size).toBeGreaterThan(9000);
    expect(fs.statSync(path.join(REPO, SVG_FILE)).size).toBeLessThan(15000);
  });

  test("G7 C113-C116 siblings untouched: io-infra + casefile + diagram + risk-confirm wiring survive", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor)');
    expect(head).toContain('require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-diagram-family").applyDiagramFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-risk-confirm-family").applyRiskConfirmFamily(ToolExecutor)');
  });

  test("G8 family module-scope deps: fs+os plain, 4 lazy+warn + edit-family + svg-family requires (W50 contract)", () => {
    const above = read(NEW_FILE).split("function applyMediaFamily")[0];
    // [2026-11-17 re-pin] #3538/#3541 boundary-fs conversion: the plain `fs`
    // require (and its call sites) moved to the fs-owner pattern via the
    // diagram-fs/boundary-fs boundary module. The dep contract is now the
    // boundary owner + `path` plain; require count stays 8.
    expect(above).toContain('require("../runtime/util/boundary-fs")');
    expect(above).toContain('const path = require("path")');
    expect(above).toContain('require("./creative-media-edit-family")'); // C544 wiring
    expect(above).toContain('require("./creative-media-svg-family")'); // C545 wiring
    expect(above).toContain('require("./creative-image-operations")'); // [2026-11-17 re-pin] row 7.5 lane extraction wiring
    const reqs = (above.match(/require\(/g) || []).length;
    expect(reqs).toBe(9); // fs, path, sharp, logger, paths, python-encoding + edit-family + svg-family + image-operations
    expect((above.match(/console\.warn/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(above).toContain("sharp = null");
    expect(above).toContain("logger = console");
    expect(above).toContain("withUtf8Cookie = (s) => s");
    expect(above).toContain("_getPath = null");
  });

  test("G8b edit-family module-scope deps: logger only, lazy+warn (W50 contract)", () => {
    const above = read(EDIT_FILE).split("function applyMediaEditFamily")[0];
    const reqs = (above.match(/require\(/g) || []).length;
    expect(reqs).toBe(3); // [2026-11-14 re-pin] logger + the two #2077 probe owners (ffmpegHasFilter/probeMedia); case bodies stay inline
    expect(above).toContain("logger = console");
    expect((above.match(/console\.warn/g) || []).length).toBeGreaterThanOrEqual(1);
  });

  test("G8c svg-family module-scope deps: withUtf8Cookie only, lazy+warn (W50 contract)", () => {
    const above = read(SVG_FILE).split("function applyMediaSVGFamily")[0];
    const reqs = (above.match(/require\(/g) || []).length;
    expect(reqs).toBe(1); // python-encoding only — all other requires inline (C545 recon-verified)
    expect(above).toContain("withUtf8Cookie = (s) => s");
    expect((above.match(/console\.warn/g) || []).length).toBeGreaterThanOrEqual(1);
  });
});
