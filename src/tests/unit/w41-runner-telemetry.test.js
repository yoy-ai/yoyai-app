import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const runnerSrc = fs.readFileSync(path.join(root, "evals/gaia-runner.js"), "utf8");

describe("W41 runner telemetry — source contracts", () => {
  it("T1: sendTask times the CDP call (elapsedMs)", () => {
    expect(runnerSrc).toContain("elapsedMs: Date.now() - _t0"); // W48 rewrite kept the timing contract
    expect(runnerSrc).toContain("elapsedMs");
  });
  it("T2: timing wraps the race (t0 before Promise.race)", () => {
    expect(runnerSrc).toMatch(/_t0 = Date\.now\(\);[\s\S]{0,120}Promise\.race/);
  });
});
