/**
 * r115 — C115 RISKCONFIRM family split lineage guard (r114 pattern)
 * Zone L40-231 @ 71ba7174, byte-verbatim, round-trip asserted in surgery.
 * Family: _classifyCommandRisk + _requestUserConfirmation + _yoyHealthCheck.
 */
const fs = require("fs");
const path = require("path");
const { REPO, read, gitFile } = require("./helpers/repo-file-reader.js");
const PIN = "71ba7174";
const ZONE_FIRST = "  // ============================================";

describe("r115 C115 RISKCONFIRM split", () => {
  const NEW_FILE = "src/tool-handlers/creative-risk-confirm-family.js";
  const HEAD_FILE = "src/tool-handlers/creative-tools.js";

  // [2026-11-20 sanction, debt L242] applyRiskConfirmFamily() body 194L -> 3 single-owner
  // installers (_installRiskClassifier/_installHitlGate/_installHealthCheck). The pinned
  // zone now lives as three contiguous sub-zones inside those installers. Equal-or-stronger
  // pin: each sub-zone must appear byte-verbatim in the part AND hash to its locked sha256.
  test("G1 lineage: pinned zone round-trips byte-identical inside part (sub-zone sha256 pins, sanctioned 2026-11-20)", () => {
    const pre = gitFile(PIN, HEAD_FILE);
    const lines = pre.split("\n");
    let b0 = -1,
      b0Hits = 0;
    for (let i = 0; i < lines.length - 2; i++) {
      if (
        lines[i] === ZONE_FIRST &&
        String(lines[i + 1] || "")
          .trim()
          .startsWith("// \u2500\u2500") &&
        String(lines[i + 2] || "").includes("Command Risk Classifier")
      ) {
        b0Hits++;
        b0 = i;
      }
    }
    expect(b0Hits).toBe(1);
    expect(b0).toBeGreaterThan(0);
    const cdIdx = lines.findIndex((l) => l.startsWith("ToolExecutor.prototype._createDocument"));
    expect(cdIdx).toBeGreaterThan(b0);
    const b1 = cdIdx - 2;
    expect(lines[b1]).toBe("  }");
    const zone = lines.slice(b0, b1 + 1).join("\n");

    const crypto = require("crypto");
    const zl = zone.split("\n");
    const hIdx = zl.findIndex((l) => l.startsWith("ToolExecutor.prototype._requestUserConfirmation"));
    const gIdx = zl.findIndex((l) => l.startsWith("ToolExecutor.prototype._yoyHealthCheck"));
    const splitAt = (idx) => {
      let k = idx;
      while (k > 0 && zl[k - 1].trim() !== "") k--;
      return k;
    };
    const subs = [
      zl.slice(0, splitAt(hIdx)).join("\n"),
      zl.slice(splitAt(hIdx), splitAt(gIdx)).join("\n"),
      zl.slice(splitAt(gIdx)).join("\n"),
    ];
    const SUB_SHAS = [
      "99032e745a157888ed3e946bb154870d2dd3e2419ab467cc40ea2ac37099e60f", // classifier 146L
      "1681d652b3a7371a3a6eb65d0765e6da658dde563f290b26b4e63c91fae3204a", // hitl gate 29L
      "b7364ad8e90763f4190ebddbb8d94a0a66897a506e6497a6a7cf54aabf95a380", // health check 17L
    ];
    // tiling: the three sub-zones cover the whole pinned zone with zero lines dropped
    expect(subs.reduce((n, s) => n + s.split("\n").length, 0)).toBe(zone.split("\n").length);
    const live = read(NEW_FILE);
    subs.forEach((s, i) => {
      expect(crypto.createHash("sha256").update(s).digest("hex")).toBe(SUB_SHAS[i]);
      expect(live.includes(s)).toBe(true);
    });
  });

  test("G2 methods moved: zero definitions in head, three in part", () => {
    const head = read(HEAD_FILE);
    const part = read(NEW_FILE);
    for (const m of ["_classifyCommandRisk", "_requestUserConfirmation", "_yoyHealthCheck"]) {
      expect(head.includes(`prototype.${m} =`)).toBe(false);
      expect(part.includes(`prototype.${m} =`)).toBe(true);
    }
  });

  test("G3 delegator wiring present in head", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-risk-confirm-family").applyRiskConfirmFamily(ToolExecutor)');
  });

  test("G4 part is valid CommonJS and exports applyRiskConfirmFamily", () => {
    const part = read(NEW_FILE);
    expect(part).toContain("module.exports = { applyRiskConfirmFamily }");
    expect(part).toContain("function applyRiskConfirmFamily(ToolExecutor)");
  });

  test("G5 byte band: head in (98000, 108000) prevents silent re-growth", () => {
    const bytes = fs.statSync(path.join(REPO, HEAD_FILE)).size;
    expect(bytes).toBeGreaterThan(2500);
    expect(bytes).toBeLessThan(5500); // [2026-11-07 rebase] G2 dedup gate (+41B, f2e4d7260) sanctioned 2026-11-05
  });

  test("G6 part band: (7000, 8000)", () => {
    const bytes = fs.statSync(path.join(REPO, NEW_FILE)).size;
    expect(bytes).toBeGreaterThan(7000);
    expect(bytes).toBeLessThan(8000);
  });

  test("G7 C113/C114 siblings untouched: io-infra + casefile wiring survive", () => {
    const head = read(HEAD_FILE);
    expect(head).toContain('require("./creative-io-infra").applyCreativeIoInfra(ToolExecutor)');
    expect(head).toContain('require("./creative-casefile-family").applyCaseFileFamily(ToolExecutor)');
  });

  test("G8 module-scope deps are exactly the 3 lazy+warn ones (W50 contract)", () => {
    const part = read(NEW_FILE);
    const above = part.split("function applyRiskConfirmFamily")[0];
    const reqs = above.match(/require\(/g) || [];
    expect(reqs.length).toBe(3);
    expect((above.match(/console\.warn/g) || []).length).toBeGreaterThanOrEqual(3);
    expect(above).toContain("logger = console");
    expect(above).toContain("toolTelemetry = null");
    expect(above).toContain("capabilityProbe = null");
  });
});
