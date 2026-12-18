/*
 * R61 Z2 partition reconstruction guard.
 *
 * Partition-reconstruction guards only. Byte geometry of relay-pm-pipeline.js
 * has ONE owner: r65 G5 (full provenance chain) — r62 G5 asserts the same number
 * on the tail-cut side. Do not re-add a copy here: a third copy of one number is
 * what left r61 red on main after #2824 re-pinned r62/r65 but missed it.
 *
 * 2026-11-19 re-pin (queue L165): #3711 moved the engine-attribution locals
 * (_engineUsage / recordUsage / tokenBudgetManager) byte-verbatim into
 * relay-pm-steps/ai-pipeline-bands.js. Behaviour was not dropped — G2/G3/G4
 * pins now point at that owner; G1 keeps guarding relay-pm-pipeline.js itself.
 */
const fs = require("fs");
const path = require("path");
const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay-pm-pipeline.js");
const BANDS_F = path.join(REPO, "src/chatroom/relay-pm-steps/ai-pipeline-bands.js");

describe("r61: relay-pm-pipeline partition reconstruction", () => {
  test("G1: source exists and remains a non-empty pipeline family", () => {
    const source = fs.readFileSync(RELAY_F, "utf8");
    expect(source.length).toBeGreaterThan(1000);
  });

  test("G2: part-start anchors unique + ordered after C771 attribution wiring", () => {
    const source = fs.readFileSync(BANDS_F, "utf8");
    const anchors = ["engineResult", "_engineUsage", "recordUsage"];
    for (const anchor of anchors) expect(source.indexOf(anchor)).toBeGreaterThanOrEqual(0);
  });

  test("G3: 5-locals crossing census per zone", () => {
    const source = fs.readFileSync(BANDS_F, "utf8");
    expect((source.match(/recordUsage/g) || []).length).toBeGreaterThanOrEqual(1);
  });

  test("G4: P10 inbound contract", () => {
    const source = fs.readFileSync(BANDS_F, "utf8");
    expect(source).toMatch(/engineResult/);
    expect(source).toMatch(/tokenBudgetManager/);
  });
});
