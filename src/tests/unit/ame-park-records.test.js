/**
 * ame-park-records.test.js
 *
 * WHY (2026-11-22 AME review F3): park reasons were free text in the unit's blockers array. "provider 429", "no API
 * key", "fixture missing" and "waiting for Boss" all landed in the same string column, so the store could not answer
 * the only question that matters: which single blocker is burning the most units. Measured consequence: 12 parked
 * units across five missions, with no way to see that they shared causes.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const { recordParked, summarizeParked, classifyParkReason } = nodeRequire("../../runtime/ame/metrics-recorder.js");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-park-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

describe("AME park records", () => {
  it("classifies the blockers that actually appeared in the data", () => {
    expect(classifyParkReason("Error: 429 Too Many Requests from z.ai")).toBe("rate-limit");
    expect(classifyParkReason("no API key for provider")).toBe("auth");
    expect(classifyParkReason("Keychain locked — 6 of 6 keys unavailable")).toBe("credentials-locked");
    expect(classifyParkReason("fixture missing: no updater in this build")).toBe("missing-fixture");
    expect(classifyParkReason("waiting for Boss decision")).toBe("needs-human");
    expect(classifyParkReason("")).toBe("no-reason-given");
  });

  it("writes a structured line that survives a round-trip", () => {
    const rec = recordParked(dir, { missionId: "m-1", unitId: "u1", unitTitle: "wire the widget", attempts: 2, reasonText: "429 quota" });
    expect(rec.reasonCode).toBe("rate-limit");
    const lines = fs.readFileSync(path.join(dir, "ame-metrics.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed.kind).toBe("park");
    expect(parsed.missionId).toBe("m-1");
    expect(parsed.attempts).toBe(2);
    expect(parsed.reasonText).toContain("429");
  });

  it("summarises which single cause is burning the most units", () => {
    recordParked(dir, { missionId: "m-1", unitId: "u1", reasonText: "429 rate limit" });
    recordParked(dir, { missionId: "m-1", unitId: "u2", reasonText: "429 rate limit" });
    recordParked(dir, { missionId: "m-2", unitId: "u3", reasonText: "no API key" });
    const s = summarizeParked(dir);
    expect(s.parks).toBe(3);
    expect(s.topCode).toBe("rate-limit");
    expect(s.byCode["rate-limit"]).toBe(2);
    expect(s.byMission["m-1"]).toBe(2);
  });

  it("never throws when the directory is unusable — metrics must not fail a run", () => {
    expect(() => recordParked("/definitely/not/a/real/dir", { reasonText: "x" })).not.toThrow();
    expect(summarizeParked("/definitely/not/a/real/dir").parks).toBe(0);
  });
});
