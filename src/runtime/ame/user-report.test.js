import { describe, it, expect } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const R = require("./user-report.js");

describe("AME G13 — user-report", () => {
  it("formatProposal surfaces objective + step count + confirm gate", () => {
    const msg = R.formatProposal({
      id: "m1",
      objective: "將 4 個網站翻譯成 11 種語言",
      plan: { units: [{ title: "a" }, { title: "b" }, { title: "c" }] },
    });
    expect(msg).toContain("AME");
    expect(msg).toContain("4 個網站翻譯成 11 種語言");
    expect(msg).toContain("3 個步驟");
    expect(msg).toContain("搞掂佢");
    expect(msg).toContain("m1");
  });

  it("formatHeartbeat shows session + progress + last unit", () => {
    const line = R.formatHeartbeat({
      missionId: "m1",
      session: 3,
      counts: { done: 5, total: 12 },
      unit: { title: "西班牙文" },
    });
    expect(line).toContain("Session 3");
    expect(line).toContain("5/12");
    expect(line).toContain("西班牙文");
  });

  it("formatHeartbeat returns null on terminal events", () => {
    expect(R.formatHeartbeat({ missionId: "m1", type: "stop" })).toBeNull();
    expect(R.formatHeartbeat({ missionId: "m1", decision: "STOP_COMPLETE" })).toBeNull();
  });

  it("formatHeartbeat surfaces the unit substance (note), not a bare tick", () => {
    const line = R.formatHeartbeat({
      missionId: "m1",
      session: 2,
      counts: { done: 3, total: 8 },
      unit: { title: "西班牙文", result: { note: "DONE — 6 pages translated" } },
    });
    expect(line).toContain("西班牙文");
    expect(line).toContain("DONE — 6 pages translated");
  });

  it("formatUnitDone renders a substantive per-unit line", () => {
    const withNote = R.formatUnitDone({ title: "DB schema", result: { note: "DONE — migration applied" } });
    expect(withNote).toContain("DB schema");
    expect(withNote).toContain("migration applied");
    expect(R.formatUnitDone({ title: "X" })).toContain("完成");
  });

  it("formatPassSummary shows session + progress + direction", () => {
    const line = R.formatPassSummary({
      missionId: "m1",
      session: 3,
      counts: { done: 5, total: 12 },
      summary: "3 units done; next: wire scheduler",
    });
    expect(line).toContain("Session 3");
    expect(line).toContain("5/12");
    expect(line).toContain("next: wire scheduler");
    expect(R.formatPassSummary({})).toBeNull();
  });

  it("formatStatus reports progress + next step", () => {
    const msg = R.formatStatus({
      id: "m1",
      objective: "audit",
      status: "active",
      units: [
        { id: "u1", status: "done" },
        { id: "u2", status: "running", title: "API layer" },
        { id: "u3", status: "pending" },
      ],
    });
    expect(msg).toContain("m1");
    expect(msg).toContain("1/3");
    expect(msg).toContain("API layer");
  });

  it("formatStatus handles no active mission", () => {
    expect(R.formatStatus({})).toContain("冇進行緊");
  });

  it("dedupCheck detects a running mission", () => {
    const host = { isRunning: (id) => id === "m1" };
    expect(R.dedupCheck(host, "m1").duplicate).toBe(true);
    expect(R.dedupCheck(host, "m2").duplicate).toBe(false);
  });

  it("dedupCheck is safe with no host", () => {
    expect(R.dedupCheck(null, "m1").duplicate).toBe(false);
  });

  it("formatTerminal maps decisions to clean messages", () => {
    expect(R.formatTerminal({ missionId: "m1", decision: "STOP_COMPLETE", sessions: 4 })).toContain("已完成");
    expect(R.formatTerminal({ missionId: "m1", decision: "STOP_DEADEND" })).toContain("卡住");
    expect(R.formatTerminal({ missionId: "m1", decision: "STOP_REVIEW" })).toContain("review");
  });
});
