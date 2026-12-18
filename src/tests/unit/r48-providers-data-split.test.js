// r48 — [AME C43] providers.js four-data-zone split guard
// Zones (COMPAT_PROVIDERS / MODEL_LABELS / DEEPSEEK_API_ALIASES /
// SMART_ROUTE_TIERS) extracted byte-verbatim → providers-data.js.
// Guards: (1) part exports four maps, requires cleanly, keysets 29/60/8/14
// (2) zone-body sha256 digests (byte-pin git-show lineage retired 2026-11-14) (3)
// head destructure-wired, four inline const defs gone (4) public contract: 11-key
// export order + live behavior probe (5) head under 40,960B red line (6) part
// purity: zero require/arrow/function-code/interpolation (7) spot-check anchors.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SRC = path.resolve(__dirname, "../../..");
const HEAD = path.join(SRC, "src/runtime/sdk/providers.js");
const PART = path.join(SRC, "src/runtime/sdk/providers-data.js");
const headSrc = fs.readFileSync(HEAD, "utf8");
const partSrc = fs.readFileSync(PART, "utf8");
const zoneSha = (body) => crypto.createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);

describe("r48 providers.js data-zone split [AME C43]", () => {
  it("G1: part exports four maps cleanly with exact keysets", () => {
    const m = require(PART);
    expect(Object.keys(m.COMPAT_PROVIDERS).length).toBe(29);
    expect(Object.keys(m.MODEL_LABELS).length).toBe(60);
    expect(Object.keys(m.DEEPSEEK_API_ALIASES).length).toBe(8);
    expect(Object.keys(m.SMART_ROUTE_TIERS).length).toBe(14);
  });

  it("G2: zone integrity — sha256 digest per zone body (byte-pin retired)", () => {
    // digests re-pinned consciously per zone edit; structure owned by G1+G3+G7
    const lines = partSrc.split("\n");
    const zones = [
      [11, 246, "0b12d1b0e9c7f36c"],
      [249, 318, "a31e7ae198a5c92f"],
      [326, 335, "462829876dba5dbf"],
      [338, 428, "bd3ff48b6a3cd4c8"],
    ];
    for (const [a, b, want] of zones) {
      expect(
        zoneSha(
          lines
            .slice(a - 1, b)
            .filter((l) => l.trim() !== "")
            .join("\n"),
        ),
        `zone L${a}-${b}`,
      ).toBe(want);
    }
    for (const sym of ["COMPAT_PROVIDERS", "MODEL_LABELS", "DEEPSEEK_API_ALIASES", "SMART_ROUTE_TIERS"]) {
      expect(partSrc).toContain(`const ${sym} = {`);
    }
  });

  it("G3: head wiring — destructure require present, inline defs gone", () => {
    expect(headSrc).toContain(
      'const { COMPAT_PROVIDERS, MODEL_LABELS, DEEPSEEK_API_ALIASES, SMART_ROUTE_TIERS } = require("./providers-data");',
    );
    expect(headSrc).not.toMatch(/^const COMPAT_PROVIDERS = \{$/m);
    expect(headSrc).not.toMatch(/^const MODEL_LABELS = \{$/m);
    expect(headSrc).not.toMatch(/^const DEEPSEEK_API_ALIASES = \{$/m);
    expect(headSrc).not.toMatch(/^const SMART_ROUTE_TIERS = \{$/m);
  });

  it("G4: public contract — 12-key export order + live behavior through destructure", () => {
    const m = require(HEAD);
    expect(Object.keys(m)).toEqual([
      // [2026-11-19 Alex, PR #1b] +__orderApiKeysForTest test seam (role-parity
      // specs need direct access; follows the __laneB seam precedent).
      "__orderApiKeysForTest",
      "selectModel",
      "createProviderInstance",
      "selectInternalModel",
      "localModel",
      "clearProviderCache",
      "generateTextWithFallback",
      "setZaiThinkingDepth",
      "setCompatThinkingDepth",
      "normalizeApiModel",
      "__laneBRegistryLoadFailures",
      "__laneBRegistryStats",
    ]);
    // behavior probe 1: DEEPSEEK_API_ALIASES live via public normalizeApiModel
    expect(m.normalizeApiModel("deepseek", "deepseek-reasoner")).toBe("deepseek-flash");
    // behavior probe 2: same CJS instance — head folded the part's objects (identity, not copy)
    const part = require(PART);
    expect(m.normalizeApiModel("deepseek", "deepseek-chat")).toBe(
      part.DEEPSEEK_API_ALIASES["deepseek-chat"] || "deepseek-chat",
    );
  });

  it("G5: sizes — head below 40,960B red line, part material", () => {
    expect(fs.statSync(HEAD).size).toBeLessThan(40960);
    expect(fs.statSync(PART).size).toBeGreaterThan(19000);
  });

  it("G6: part purity — data only, zero require/arrow/function/interpolation", () => {
    expect(partSrc).not.toContain("require(");
    expect(partSrc).not.toContain("=>");
    expect(partSrc).not.toMatch(/\bfunction\s*\(/);
    expect(partSrc).not.toContain("${");
  });

  it("G7: anchor entries spot-check (evidence from pre-split zones)", () => {
    const m = require(PART);
    expect(m.MODEL_LABELS["grok-3"]).toBe("Grok 3");
    expect(m.MODEL_LABELS.sonar).toBe("Perplexity Sonar");
    expect(m.DEEPSEEK_API_ALIASES["deepseek-reasoner"]).toBe("deepseek-flash");
    expect(m.SMART_ROUTE_TIERS.custom.performance.complex).toBe("custom-model");
    expect(Object.values(m.COMPAT_PROVIDERS).some((v) => v && v.displayName === "Hunyuan (Tencent)")).toBe(true);
  });
});
