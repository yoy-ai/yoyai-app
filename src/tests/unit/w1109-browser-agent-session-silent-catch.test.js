// Pin: web-browser-agent-session.js silent-catch sweep (W1109, 12 sites)
// Contract locked:
//   1. Structural: the REAL audit (scripts/audit-silent-catch.cjs) reports ZERO findings for this file
//      — spawned directly, zero-drift mirror (no re-implementation of espree logic)
//   2. Behavior: corrupt-checkpoint catch keeps a warn-once trail (not silent, not spammy)
//   3. Module surface unchanged: reaper + checkpoint exports intact
import { describe, it, expect } from "vitest";
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.resolve(__dirname, "../../tools/web-browser-agent-session.js");
const src = fs.readFileSync(SRC, "utf8");

function runAudit() {
  // Audit prints findings (EMPTY/SILENT lines) and ratchets vs baseline; we only
  // care that OUR file is absent from its output. Same invocation as AME heartbeat.
  return execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
}

describe("W1109 pin: web-browser-agent-session silent catches", () => {
  it("structural: real audit reports 0 findings for web-browser-agent-session.js", () => {
    const out = runAudit();
    expect(out).not.toContain("web-browser-agent-session.js");
  });

  it("warn-once trail survives: corrupt checkpoint warns once, guard set", () => {
    // [2026-11-14] hand-rolled _laneBCheckpointWarned pair deleted -> pin the owner.
    expect(src).toMatch(/function _reaperWarnOnce\(label, message\)/);
    expect(src).toMatch(/_reaperWarnOnce\(\s*\n?\s*"checkpoint-read"/);
    expect(src).toMatch(/checkpoint read\/parse failed — agent session state not restored/);
    // [2026-11-13] `acks >= 6` deleted: a vocabulary count is a byte-pin — it
    // fired when two DUPLICATE acknowledged catches merged into one owner. The
    // espree audit above is the structural authority; here we pin one anchor
    // per ack FAMILY that carries recovery intent.
    expect(src).toMatch(/already gone — expected:/); // reaper kill race
    expect(src).toMatch(/best-effort cleanup:/); // process-exit browser teardown
    expect(src).toMatch(/checkpoint read\/parse failed/); // checkpoint recovery
  });

  it("module surface unchanged: reaper + checkpoint exports intact", () => {
    const mod = require(SRC);
    expect(typeof mod.reapOrphanBrowsers).toBe("function");
    expect(typeof mod.startOrphanReaper).toBe("function");
    expect(typeof mod.saveCheckpoint).toBe("function");
    expect(typeof mod.loadCheckpoint).toBe("function");
    // single warn-once owner behind the unchanged seam: keys are the contract.
    const counters = mod.__laneBCounters();
    expect(Object.keys(counters).sort()).toEqual(
      ["cdpPortResolveFailures", "checkpointErrors", "reapErrors", "shellReapErrors"].sort(),
    );
  });
});
