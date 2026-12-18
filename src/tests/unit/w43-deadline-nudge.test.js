// [W43 2026-10-17] Deadline-nudge contract: timeout tasks get a same-chat final call.
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const src = readFileSync(new URL("../../../evals/gaia-runner.js", import.meta.url), "utf8");

describe("W43 deadline-nudge (gaia-runner)", () => {
  it("declares a NUDGE_MS budget from --nudge-ms arg (default 90s)", () => {
    expect(src).toContain('getArg("nudge-ms", "90000")');
  });
  it("sendTaskWithNudge splits budget: main gets timeout - nudge (never starved below 60%)", () => {
    expect(src).toMatch(/Math\.max\(timeoutMs - nudgeMs,\s*Math\.floor\(timeoutMs \* 0\.6\)\)/);
  });
  it("phase 1 timeout (and ONLY timeout) triggers the nudge path — real errors propagate", () => {
    expect(src).toMatch(/if \(String\(e && e\.message\) !== "timeout"\) throw e/);
  });
  it("nudge message forbids further research and demands the exact FINAL ANSWER format", () => {
    expect(src).toMatch(/DEADLINE REACHED\. STOP all research/i);
    expect(src).toMatch(/FINAL ANSWER: <answer/);
  });
  it("runner wires nudged results: rescue counter + per-task nudged flag + report attribution", () => {
    expect(src).toMatch(/if \(ok && nudged\) nudgedRescued\+\+/);
    expect(src).toMatch(/nudged \? ", nudge" : ""/);
    expect(src).toMatch(/deadline-nudge rescued \$\{nudgedRescued\}/);
  });
  it("keeps W39 extraction guards intact (garbage patterns not bypassed by nudge path)", () => {
    expect(src.match(/GARBAGE_PATTERNS/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
