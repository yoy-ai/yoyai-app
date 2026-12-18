/**
 * [win-sync w1134d] The preflight hard-gated every document format on the INSTANCE venv alone. pyImport() already
 * walks the candidate chain (instance venv → app-data venv → system pythons), so the gate refused a working
 * interpreter one step down — the user saw "python-docx not in venv" while a complete venv could build the file.
 *
 * A gate that blocks a working path is worse than no gate: it converts a working feature into a refusal.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = readFileSync(path.join(ROOT, "src/capability-probe.js"), "utf8");

describe("the document probe follows the resolver chain", () => {
  it("no document capability is gated on hasVenv alone", () => {
    const gated = SRC.split("\n").filter((l) => /const has[A-Z]\w* = hasVenv && pyImport/.test(l));
    expect(gated, `still gated:\n${gated.join("\n")}`).toHaveLength(0);
  });

  it("each format probes the module the writer actually imports", () => {
    expect(SRC).toMatch(/hasPythonDocx = pyImport\("docx"\)/);
    expect(SRC).toMatch(/hasOpenpyxl = pyImport\("openpyxl"\)/);
    expect(SRC).toMatch(/hasPptx = pyImport\("pptx"\)/);
    expect(SRC).toMatch(/hasOdfpy = pyImport\("odf"\)/);
    expect(SRC).toMatch(/hasPillow = pyImport\("PIL"\)/);
  });

  it("odt/ods/odp report odfpy, not the OOXML libraries (w1134b reality)", () => {
    expect(SRC).toMatch(/results\.doc_odt = status\(hasOdfpy/);
    expect(SRC).toMatch(/results\.doc_ods = status\(hasOdfpy/);
    expect(SRC).toMatch(/results\.doc_odp = status\(hasOdfpy/);
  });

  it("the reason text does not claim 'not in venv' while probing a chain", () => {
    // code lines only: the history comment quotes the OLD message on purpose
    const code = SRC.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    const liars = code.filter((l) => /not in venv"/.test(l));
    expect(liars, `still claims venv-only:\n${liars.join("\n")}`).toHaveLength(0);
    expect(SRC).toMatch(/not in any python on the chain/);
  });
});
