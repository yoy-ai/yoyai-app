/**
 * R10 — Learning system acceptance tests
 * Contract: 用戶更正優先 · 一次性要求唔永久化 · 無證據唔當成功經驗 · 密鑰唔入永久記憶
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;
const fs = require("fs");
const path = require("path");
const os = require("os");

const OutcomeLearning = require("../../runtime/sdk/memory/OutcomeLearning");
const PreferenceConsolidator = require("../../runtime/sdk/memory/PreferenceConsolidator");

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r10-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("R10-F001 — no evidence = no success record", () => {
  test("claim with zero evidence is rejected", () => {
    const ol = new OutcomeLearning(tmp);
    const ok = ol.record({
      task: "Fix the login bug in relay module permanently today",
      result:
        "Fixed the login bug in the relay module completely and verified it works now with all thirteen tests green.",
      evidence: [], // ← no evidence
    });
    expect(ok).toBe(false);
  });
  test("claim with real tool evidence is accepted", () => {
    const ol = new OutcomeLearning(tmp);
    const ok = ol.record({
      task: "Fix the login bug in relay module permanently today",
      result:
        "Fixed the login bug in the relay module completely and verified it works now with all thirteen tests green.",
      evidence: [{ tool: "run_tests", output: "13 passed, 0 failed in 1.2s" }],
    });
    expect(ok).toBe(true);
  });
});

describe("R10-F002 — one-time requests never permanentize", () => {
  test("今次-qualified statement never reaches the store", () => {
    const pc = new PreferenceConsolidator(tmp);
    const r1 = pc.observe("我喜歡用紫色主題，今次咁啦就好");
    expect(r1).toBeNull(); // filtered before any write
    // One-off filter short-circuits BEFORE file creation — assert behavior,
    // not file existence (file is legitimately absent).
    expect(fs.existsSync(pc.path)).toBe(false);
  });
  test("unqualified statement still confirms after 3 strikes", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    const c = pc.observe("我喜歡用深色模式");
    expect(c).not.toBeNull();
    expect(c.text).toContain("深色模式");
  });
});

describe("R10-F003 — user correction withdraws confirmed preference", () => {
  test("negation removes the confirmed pref and its count", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我喜歡用深色模式");
    pc.observe("我喜歡用深色模式");
    const c3 = pc.observe("我喜歡用深色模式"); // confirms at 3rd strike
    expect(c3).not.toBeNull();
    // user corrects — withdrawal must return null (not re-confirm) and clear state
    const w = pc.observe("唔再用深色模式");
    expect(w).toBeNull();
    const state = JSON.parse(fs.readFileSync(pc.path, "utf8"));
    expect(state.confirmed.length).toBe(0);
    expect(state.observations["用深色模式"]).toBeUndefined();
  });
});

describe("R10-F004 — secret masking parity (prefs echo into EVERY prompt)", () => {
  test("sk- key never enters the preference store", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe("我prefer api key = sk-proj-AbCdEf123456789012345678");
    if (fs.existsSync(pc.path)) {
      const raw = fs.readFileSync(pc.path, "utf8");
      expect(raw).not.toContain("sk-proj-AbCdEf");
    }
    // Regardless of extraction, the raw key must never survive anywhere
    const r = pc.observe("api key sk-proj-AbCdEf123456789012345678 都係咁用");
    if (r) expect(r.text).not.toContain("sk-proj-AbCdEf");
  });
  test("JWT never enters the preference store", () => {
    const pc = new PreferenceConsolidator(tmp);
    pc.observe(
      "我prefer token = eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N65Iqw=",
    );
    if (fs.existsSync(pc.path)) {
      const raw = fs.readFileSync(pc.path, "utf8");
      expect(raw).not.toContain("eyJhbGciOiJIUzI1NiIs");
    }
  });
});
