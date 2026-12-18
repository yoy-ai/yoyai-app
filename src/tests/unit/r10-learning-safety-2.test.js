/**
 * R10 second-pass sweep — acceptance tests for the three newly fixed defects.
 * Contract: 用戶更正優先（任何階段） · 錯誤結果唔升格成功經驗 · 學習項可解釋
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;
const fs = require("fs");
const path = require("path");
const os = require("os");

const OutcomeLearning = require("../../runtime/sdk/memory/OutcomeLearning");
const PreferenceConsolidator = require("../../runtime/sdk/memory/PreferenceConsolidator");

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r10b-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function readState(pc) {
  return JSON.parse(fs.readFileSync(pc.path, "utf8"));
}

describe("R10-F005 — a correction wins at ANY stage, not only after confirmation", () => {
  test("retraction issued BEFORE the 3rd strike cancels the in-flight count", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式"); // obs = 1
    const w = pc.observe("唔再用深色模式"); // user retracts before confirm
    const after = readState(pc);
    expect(w).toBeNull();
    expect(after.observations["用深色模式"]).toBeUndefined();
  });

  test("a retracted preference cannot be re-confirmed by 3 later statements", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("唔再用深色模式"); // correction
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    const c = pc.observe("我喜歡用深色模式");
    // Counting restarted from zero after the correction, so the 3rd NEW
    // observation is what confirms — never the pre-correction tail.
    expect(c).not.toBeNull();
    expect(readState(pc).confirmed[0].confidence).toBe(3);
  });

  test("regression: retraction of an ALREADY-confirmed preference still works", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    expect(pc.observe("我喜歡用深色模式")).not.toBeNull(); // confirmed
    const w = pc.observe("唔再用深色模式");
    expect(w).toBeNull();
    const after = readState(pc);
    expect(after.confirmed.length).toBe(0);
    expect(after.observations["用深色模式"]).toBeUndefined();
  });
});

describe("R10-F006 — a failed run must never become a success experience", () => {
  const base = {
    task: "Fix the login bug in relay module permanently today",
    result:
      "Fixed the login bug in the relay module completely and verified it works now with all thirteen tests green.",
  };

  test("failure tally (13 failed, 0 passed) is rejected", () => {
    const ol = new OutcomeLearning(tmp);
    expect(
      ol.record({ ...base, evidence: [{ tool: "run_tests", output: "FAILED: 13 failed, 0 passed — build error" }] }),
    ).toBe(false);
  });

  test("explicit non-zero exit code is rejected", () => {
    const ol = new OutcomeLearning(tmp);
    expect(
      ol.record({
        ...base,
        evidence: [{ tool: "shell_exec", output: "npm run build finished, exit code 1, nothing written" }],
      }),
    ).toBe(false);
  });

  test("'command not found' is rejected", () => {
    const ol = new OutcomeLearning(tmp);
    expect(
      ol.record({
        ...base,
        evidence: [{ tool: "shell_exec", output: "sh: node: command not found, cannot continue further" }],
      }),
    ).toBe(false);
  });

  test("ANTI-OVERBLOCK: a clean '13 passed, 0 failed' run is still accepted", () => {
    const ol = new OutcomeLearning(tmp);
    expect(
      ol.record({ ...base, evidence: [{ tool: "run_tests", output: "13 passed, 0 failed in 1.2s — all green" }] }),
    ).toBe(true);
  });

  test("ANTI-OVERBLOCK: the word 'failed' inside a passing summary is not a failure", () => {
    const ol = new OutcomeLearning(tmp);
    expect(
      ol.record({
        ...base,
        evidence: [{ tool: "run_tests", output: "1854 passed, 0 failed — no failures detected at all" }],
      }),
    ).toBe(true);
  });

  test("mixed evidence: one clean item is enough to accept", () => {
    const ol = new OutcomeLearning(tmp);
    const ok = ol.record({
      ...base,
      evidence: [
        { tool: "run_tests", output: "FAILED: 13 failed, 0 passed — exit code 1" },
        { tool: "run_tests", output: "1839 passed, 0 failed in 42s after the fix" },
      ],
    });
    expect(ok).toBe(true);
    const kb = fs.readFileSync(ol.knowledgePath, "utf8");
    expect(kb).toContain("1839 passed");
    expect(kb).not.toContain("13 failed, 0 passed"); // failed evidence is not stored
  });

  test("evidence with no failure signal is unaffected (regression)", () => {
    const ol = new OutcomeLearning(tmp);
    expect(
      ol.record({
        ...base,
        evidence: [{ tool: "run_tests", output: "all checks completed successfully, nothing to report" }],
      }),
    ).toBe(true);
  });
});

describe("R10-F007 — every confirmed learning item is explainable", () => {
  test("confirmed preference records source and confidence", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    const c = pc.observe("我喜歡用深色模式");
    expect(c).not.toBeNull();
    const item = readState(pc).confirmed[0];
    expect(item.source).toBe("user-explicit");
    expect(item.confidence).toBe(3);
    expect(typeof item.confirmedAt).toBe("string");
  });

  test("withdrawn item disappears entirely — nothing left to explain away", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    pc.observe("唔再用深色模式");
    const after = readState(pc);
    expect(after.confirmed.length).toBe(0);
    expect(JSON.stringify(after)).not.toContain("深色模式");
  });
});
