import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const R = (f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), f), "utf8");
const runnerSrc = R("../../../evals/gaia-runner.js");
const agentSrc = R("../../runtime/sdk/agent.js") + "\n" + R("../../runtime/sdk/agent-run-inner.js"); // [u209 split] union read
const memMod = R("../../runtime/sdk/memory-recall.js"); // [AME C286] recall interior extracted (C282)

describe("W45/W46 A/B/C-class GAIA fixes", () => {
  it("B1: normalize strips unit words from numeric answers", () => {
    expect(runnerSrc).toContain("W45-B");
    expect(runnerSrc).toMatch(/times\|people\|persons\|articles/);
  });
  it("B2: unit-strip only fires when a bare number precedes the unit", () => {
    expect(runnerSrc).toMatch(/asNum\[1\]\.replace/);
  });
  it("C1: post-reply follow-up fires when FINAL ANSWER marker missing", () => {
    expect(runnerSrc).toContain("W46-C");
    expect(runnerSrc).toContain("did NOT include the required final line");
  });
  it("C2: follow-up marks the task as nudged with C-rescue note", () => {
    expect(runnerSrc).toContain("[C-rescue]");
  });
  it("A1: agent suppresses DCI recall in qa-benchmark mode", () => {
    expect(memMod).toContain("W45-A"); // [AME C286] suppression block lives in memory-recall.js (C282)
    expect(memMod).toContain("DCI recall suppressed");
  });
  it("A2: benchmark flag reads qaBenchmark or qaRoute=runtime from opts", () => {
    expect(agentSrc).toMatch(/_opts\.qaBenchmark \|\| this\._opts\.qaRoute === "runtime"/);
  });
  it("A3: non-benchmark path still calls searchMemories", () => {
    expect(memMod).toMatch(/else \{[\s\S]{0,80}searchMemories\(text/); // [AME C286] else-branch lives in memory-recall.js (C282)
  });
});
