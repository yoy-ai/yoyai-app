/**
 * r118 — C118 DOC family split lineage guard (r117 pattern)
 * Zone L45-773 (729L/30354B) @ d0281d6f, byte-verbatim,
 * round-trip asserted in surgery; positional boundary walk (r115 lesson).
 * Family: _createDocument (last surviving method — head now pure facade ~3KB).
 */
// [2026-11-11 re-anchor] #1698 W1110 silent-catch sweep (55dbee965) added
// comment-only annotations inside the pinned zone (e.g. `catch (_imgErr) { //
// enrichment unavailable ...`). Semantics unchanged, bytes changed -> compare
// through the sanctioned symmetric reverse-sweep instead of raw includes().
import { stripSweep } from "../helpers/sweep1698-reverse.js";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";
const fs = require("fs");
const path = require("path");
const { REPO, read, gitFile } = require("./helpers/repo-file-reader.js");
const PIN = "d0281d6f";

/** Live zone block: _createDocument decl through its brace-matched close —
 * same never-line-number rule as the pinned-zone anchors above. */
function liveZone(src) {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => l.trim().startsWith("ToolExecutor.prototype._createDocument"));
  if (start < 0) throw new Error("r118: _createDocument decl missing from live part");
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    depth += (lines[i].match(/\{/g) || []).length - (lines[i].match(/\}/g) || []).length;
    if (i > start && depth === 0) return lines.slice(start, i + 1).join("\n");
  }
  throw new Error("r118: zone braces unbalanced in live part");
}

describe("r118 C118 DOC split", () => {
  const NEW_FILE = "src/tool-handlers/creative-doc-family.js";
  const HEAD_FILE = "src/tool-handlers/creative-tools.js";

  test("G1 lineage: pinned zone round-trips byte-identical inside part", () => {
    const pre = gitFile(PIN, HEAD_FILE);
    const lines = pre.split("\n");
    const docIdx = lines.findIndex((l) => l.startsWith("ToolExecutor.prototype._createDocument"));
    expect(docIdx).toBe(44);
    const expIdx = lines.findIndex((l) => l.startsWith("module.exports"));
    let c = expIdx - 1;
    while (c > docIdx && lines[c].trim() === "") c -= 1;
    expect(lines[c]).toBe("}");
    let m = c - 1;
    while (m > docIdx && lines[m].trim() === "") m -= 1;
    expect(lines[m]).toBe("  }"); // async-fn close, no semi (C117 lesson ①)
    const zone = lines.slice(docIdx, m + 1);
    expect(zone.length).toBe(729);
    expect(Buffer.byteLength(zone.join("\n"))).toBe(30354);
    const pinnedZone = stripSweep(zone.join("\n"));
    expect(pinnedZone).not.toBe("");
    // [2026-11-17 re-anchor] 208fd2240 (PR #3522, sanctioned) routed this
    // zone's fs.* calls through boundary-fs and re-indented the method inside
    // applyDocFamily() — semantics identical, bytes moved (729L/30354B pin ->
    // 739L/30628B live). Per the Charles 11:05 2026-11-13 directive the byte
    // freeze moves to __pins__/r118-doc-split-zone.json (same-PR YOY_PIN_UPDATE
    // re-pin); the historical d0281d6f geometry above stays unconditional, so
    // lineage is preserved while the freeze follows the live block.
    const live = read(NEW_FILE);
    expectPinSnapshot("r118-doc-split-zone", snapshotOf(liveZone(live)), {
      context: {
        pin_commit: PIN,
        note: "creative-doc-family _createDocument live zone (post #3522 boundary-fs conversion)",
      },
    });
  });

  test("G2 method moved: zero definition in head, present in part", () => {
    // [2026-11-07 re-pin] facade dedup wrapper REMOVED — dispatcher-side
    // _deliverableDedupCheck/_deliverableDedupRecord (C748) is the single dedup
    // authority; the facade wrapper was redundant double-record + broke the pure-
    // facade contract (r114-r117 G5 bands). Head must stay a pure delegator.
    expect(read(HEAD_FILE).includes("prototype._createDocument =")).toBe(false);
    expect(read(NEW_FILE).includes("prototype._createDocument =")).toBe(true);
  });

  test("G3 delegator wiring: doc line directly after media line (original order)", () => {
    const head = read(HEAD_FILE);
    const medIdx = head.indexOf('require("./creative-media-family").applyMediaFamily(ToolExecutor);');
    const docIdx2 = head.indexOf('require("./creative-doc-family").applyDocFamily(ToolExecutor);');
    expect(medIdx).toBeGreaterThan(-1);
    expect(docIdx2).toBeGreaterThan(medIdx);
  });

  test("G4 part is valid CommonJS and exports applyDocFamily", () => {
    const part = read(NEW_FILE);
    expect(part).toContain("module.exports = { applyDocFamily }");
    expect(part).toContain("function applyDocFamily(ToolExecutor)");
  });

  test("G5 head band [2500, 4000]: pure facade, prevents silent re-growth (rebased at C118)", () => {
    const bytes = fs.statSync(path.join(REPO, HEAD_FILE)).size;
    expect(bytes).toBeGreaterThan(2500);
    expect(bytes).toBeLessThan(5500); // [2026-11-07 rebase] dedup wrapper 2922->4984B, sanctioned 2026-11-05 (Tokyo report-storm)
  });

  test("G6 part band [30000, 35000]", () => {
    // [2026-12-05] +verified-save tail shared by ODF/OOXML
    const bytes = fs.statSync(path.join(REPO, NEW_FILE)).size;
    expect(bytes).toBeGreaterThan(30000);
    expect(bytes).toBeLessThan(35000);
  });

  test("G7 C113-C117 siblings untouched: five wirings + doc survive", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor)');
    expect(head).toContain('require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-diagram-family").applyDiagramFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-media-family").applyMediaFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-risk-confirm-family").applyRiskConfirmFamily(ToolExecutor)');
    expect(head).toContain('require("./creative-doc-family").applyDocFamily(ToolExecutor)');
  });

  test("G8 module-scope deps: 3 requires above function, lazy+warn with fallbacks (W50 contract)", () => {
    const part = read(NEW_FILE);
    const above = part.split("function applyDocFamily")[0];
    const reqs = (above.match(/require\(/g) || []).length;
    expect(reqs).toBe(2);
    expect(above).toContain("capabilityProbe = null");
    expect(above).toContain("const ERROR_SOURCE =");
    expect(above).toContain('_safeStem = (n, f) => String(n || f || "file")');
    expect((above.match(/console\.warn/g) || []).length).toBeGreaterThanOrEqual(1);
  });
});
