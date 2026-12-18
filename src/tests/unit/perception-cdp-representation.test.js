/**
 * perception-cdp-representation.test.js — CDP lane must share the page-representation
 * contract, not hand-roll a second weaker extractor.
 *
 * Why a source-level pin: getPageRepresentation() needs a live CDP client, so the
 * cheapest honest guard is the shape of the injected extractor plus the module
 * hand-off. This is the same pattern the repo already uses for production callers.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(process.cwd(), "src/tools/cdp-registry.js");

function readSource() {
  return fs.readFileSync(FILE, "utf8");
}

function extractorSource() {
  const s = readSource();
  const idx = s.indexOf("async function getPageRepresentation");
  expect(idx).toBeGreaterThan(-1);
  const st = s.indexOf("expression: `", idx);
  // [DRIFT 2026-11-29 U7-wiring 5e9f4c3a2] the withEvaluateTimeout wrap reflowed
  // returnByValue 6->10 spaces deep (prettier). Extractor bytes unchanged; marker
  // is now indent-tolerant. Moved owner, same contract.
  const enMatch = /\`,\n\s+returnByValue/.exec(s.slice(st));
  const en = enMatch ? st + enMatch.index : -1;
  expect(st).toBeGreaterThan(-1);
  expect(en).toBeGreaterThan(st);
  return s
    .slice(st + "expression: `".length, en)
    .replace(/\\\\/g, "\\")
    .replace(/\\`/g, "`")
    .replace(/\\\$/g, "$");
}

describe("CDP lane — page representation contract", () => {
  it("shares the page-representation module instead of a private extractor", () => {
    const s = readSource();
    expect(s).toContain('require("./page-representation")');
    expect(s).toContain("buildPageRepresentationFromHTML");
  });

  it("uses the module as a real fallback, not a dead import", () => {
    const s = readSource();
    expect(s).toContain("buildPageRepresentationFromHTML(_html");
    expect(s).toContain("html-fallback");
  });

  it("emits the same sections the Playwright path emits", () => {
    const code = extractorSource();
    for (const section of ["## Landmarks", "## Links", "## Form #", "## Content"]) {
      expect(code).toContain(section);
    }
  });

  it("reports a token estimate so token drift is measurable", () => {
    const code = extractorSource();
    expect(code).toContain("tokenEstimate");
    expect(code).toContain("Math.ceil(");
  });

  it("never surfaces password or hidden inputs", () => {
    const code = extractorSource();
    expect(code).toContain('ctrlType === "password"');
    expect(code).toContain('ctrlType === "hidden"');
    // and they must not enter the ref registry either
    const s = readSource();
    expect(s).toContain('not([type="password"])');
  });

  it("the injected extractor is syntactically valid JavaScript", () => {
    const code = extractorSource();
    expect(() => new Function(code)).not.toThrow();
  });

  it("dedupes links by absolute URL", () => {
    const code = extractorSource();
    expect(code).toContain("_seen");
  });
});
