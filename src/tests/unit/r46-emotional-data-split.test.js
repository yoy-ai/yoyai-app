// r46 — [AME C41] emotional-engine.js data-zone split guard
// Zone L51-158 (8,055B: DEFAULT_DISPOSITION/EMOTIONS/DETECTORS/decay consts)
// extracted byte-verbatim → emotional-engine-data.js @ pin 39656df9.
// Guards: (1) part exports 6 symbols (2) head destructure-wired (3) public
// contract unchanged (4) identity re-export not copy (5) cross-lang detector
// behavior intact (6) head below red line (7) part stays small data fragment.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");
const HEAD = path.join(SRC, "src/runtime/sdk/memory/emotional-engine.js");
const PART = path.join(SRC, "src/runtime/sdk/memory/emotional-engine-data.js");
const headSrc = fs.readFileSync(HEAD, "utf8");
const partSrc = fs.readFileSync(PART, "utf8");
const SYMBOLS = ["DEFAULT_DISPOSITION", "EMOTIONS", "DETECTORS", "IMMEDIATE_DECAY", "MOOD_DECAY", "MIN_SALIENCE"];

describe("r46 emotional-engine data split [AME C41]", () => {
  it("G1: part file exports all six zone symbols", () => {
    const m = partSrc.match(/module\.exports = \{[\s\S]*?\};/);
    expect(m).toBeTruthy();
    for (const s of SYMBOLS) expect(m[0]).toMatch(new RegExp(`\\b${s}\\b`));
  });

  it("G2: head destructure-requires the part (wiring intact)", () => {
    expect(headSrc).toMatch(/require\("\.\/emotional-engine-data\.js"\)/);
    const m = headSrc.match(/const \{[\s\S]*?\} = require\("\.\/emotional-engine-data\.js"\);/);
    expect(m).toBeTruthy();
    for (const s of SYMBOLS) expect(m[0]).toMatch(new RegExp(`\\b${s}\\b`));
  });

  it("G3: public module.exports contract unchanged (EMOTIONS/DETECTORS/TIME_BANDS/RHYTHM_DIRECTIVES)", () => {
    const m = headSrc.match(/module\.exports = \{[\s\S]*?\};/);
    expect(m).toBeTruthy();
    for (const s of ["EMOTIONS", "DETECTORS", "TIME_BANDS", "RHYTHM_DIRECTIVES", "BEHAVIOUR_DIRECTIVES"]) {
      expect(m[0]).toMatch(new RegExp(`\\b${s}\\b`));
    }
  });

  it("G4: identity re-export — head.EMOTIONS === part.EMOTIONS (not a copy)", () => {
    const data = require(PART);
    const ee = require(HEAD);
    expect(ee.EMOTIONS).toBe(data.EMOTIONS);
    expect(ee.DETECTORS).toBe(data.DETECTORS);
  });

  it("G5: cross-lang detector behavior intact (praise fires on 粵語, null on neutral)", () => {
    const data = require(PART);
    const praise = data.DETECTORS.find((d) => d.name === "praise");
    expect(praise).toBeTruthy();
    expect(praise.test("多謝晒你，做得好")).toEqual({ emotion: "joy", intensity: 0.6 });
    expect(praise.test("the weather today is 24 degrees")).toBe(null);
    expect(Object.keys(data.EMOTIONS).length).toBe(8);
    expect(data.DETECTORS.length).toBe(8);
    expect(data.IMMEDIATE_DECAY).toBe(0.35);
  });

  it("G6: head below 40KB red line (threshold: actual 33,567 + drift margin)", () => {
    expect(fs.statSync(HEAD).size).toBeLessThan(36000);
  });

  it("G7: part stays a small data fragment (threshold: actual 8,515 + drift margin)", () => {
    expect(fs.statSync(PART).size).toBeLessThan(10000);
    // purity: zero requires in part body (data-only discipline)
    const body = partSrc.slice(partSrc.indexOf("*/\n") + 3);
    expect(body).not.toMatch(/require\(/);
  });
});
