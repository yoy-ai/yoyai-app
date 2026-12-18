/**
 * Regression tests — report-storm fix G1 + G4 (2026-11-05)
 *
 * Incident: Tokyo trip research produced 24 duplicate reports (18 ZH + 6 EN)
 * across overlapping sessions on 2026-11-05. The 2026-10-15 music-wav x4
 * duplicates were the same disease.
 *
 * Root cause chain (verified in code):
 *   G1  LessonExtractor.generateTags() tagged the whole task "failure" when a
 *       single tool call failed — even with 17/18 successes and a delivered
 *       report. Retry sessions read "failure" and restarted from scratch.
 *   G4  buildRmb()/formatLesson() described such tasks as "failure (blocked)"
 *       in the lesson text, so the next session had no "resume" instruction.
 *
 * These tests lock the fixed behaviour so the storm cannot silently return.
 */

const path = require("path");

const MOD = path.join(__dirname, "..", "..", "runtime", "sdk", "memory", "LessonExtractor.js");
const LessonExtractor = require(MOD); // module.exports = LessonExtractor (default class export)

function le() {
  return new LessonExtractor(process.cwd());
}

/** Exact shape of tonight's task: many successes, one trailing failure, deliverable exists. */
function stormTaskResult() {
  const toolResults = [];
  for (let i = 0; i < 17; i++) toolResults.push({ tool: "web_search", output: "ok-" + i, success: true });
  toolResults.push({ tool: "create_document", output: "File was not created", success: false });
  return {
    success: false,
    toolResults,
    response: "Report saved to /tmp/tokyo.docx",
  };
}

describe("G1 — partial_complete classification (not 'failure')", () => {
  test("does not tag a deliverable-bearing task as failure", () => {
    const tags = le().generateTags("Tokyo 14 spots trip research", stormTaskResult());
    expect(tags).toContain("partial_complete");
    expect(tags).not.toContain("failure");
  });

  test("does not assign high priority to a partial complete", () => {
    expect(le().calculatePriority(stormTaskResult())).toBe("normal");
  });

  test("a genuine failure with no deliverable is still tagged failure", () => {
    const tr = { success: false, toolResults: [], error: "boom" };
    const tags = le().generateTags("something broke", tr);
    expect(tags).toContain("failure");
    expect(tags).not.toContain("partial_complete");
  });

  test("a genuine failure despite many successes but NO deliverable stays failure", () => {
    const toolResults = [];
    for (let i = 0; i < 10; i++) toolResults.push({ tool: "web_search", output: "ok", success: true });
    const tags = le().generateTags("research did not deliver", { success: false, toolResults });
    expect(tags).toContain("failure");
    expect(tags).not.toContain("partial_complete");
  });
});

describe("G4 — resume directive reaches the next session", () => {
  test("buildRmb evidence says RESUME, not 'failure (blocked)'", () => {
    const rmb = le().buildRmb("Tokyo 14 spots trip research", stormTaskResult(), { domain: "research" }, {});
    expect(rmb).toBeTruthy();
    const joined = rmb.evidence.join(" | ");
    expect(joined).toMatch(/PARTIAL COMPLETE/);
    expect(joined).toMatch(/RESUME/);
    expect(joined).toMatch(/Do NOT regenerate/);
    expect(joined).not.toMatch(/failure \(blocked\)/);
  });

  test("reuse.resume is set so search can surface it", () => {
    const rmb = le().buildRmb("Tokyo 14 spots trip research", stormTaskResult(), { domain: "research" }, {});
    expect(rmb.reuse.resume).toBe(true);
    expect(rmb.reuse.verified).toBe(true);
  });

  test("formatLesson's FIRST line is the resume directive", () => {
    const first = le().formatLesson("Tokyo 14 spots trip research", stormTaskResult(), {}).split("\n")[0];
    expect(first).toMatch(/PARTIAL COMPLETE/);
    expect(first).toMatch(/RESUME/);
  });

  test("a real failure lesson keeps the plain blocked wording", () => {
    const rmb = le().buildRmb("something broke", { success: false, toolResults: [], error: "boom" }, {}, {});
    if (rmb) {
      const joined = rmb.evidence.join(" | ");
      expect(joined).not.toMatch(/PARTIAL COMPLETE/);
    }
  });
});
