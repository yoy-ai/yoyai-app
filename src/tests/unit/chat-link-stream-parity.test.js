import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * W6 wiring: run the chat-link stream-parity suite (24 checks —
 * throttle / bubble state machine / relay→phone wiring / SW cache)
 * as part of `npm test`.
 *
 * Source of truth: scripts/chat-link-rig/stream-parity-test.js
 * This wrapper spawns it and fails if any check fails (exit != 0).
 *
 * NOTE: this file lives at src/tests/unit/, so the repo root is
 * THREE levels up (src/tests/unit -> src -> repo root).
 */
const RIG_SCRIPT = path.resolve(__dirname, "../../../scripts/chat-link-rig/stream-parity-test.js");
const SOURCE_ROOT = path.resolve(__dirname, "../../..");

describe("chat-link stream parity (W6 wired)", () => {
  it("stream-parity suite: all checks pass (24/24)", () => {
    let stdout = "";
    try {
      stdout = execFileSync("node", [RIG_SCRIPT], {
        cwd: SOURCE_ROOT,
        encoding: "utf8",
        timeout: 30_000,
      });
    } catch (err) {
      // Non-zero exit — include the rig output so the failure is diagnosable
      throw new Error(`stream-parity rig failed:\n${err.stdout || ""}\n${err.message}`);
    }
    const m = stdout.match(/STREAM PARITY:\s*(\d+) passed,\s*(\d+) failed/);
    expect(m, `rig did not print summary line. Output:\n${stdout}`).toBeTruthy();
    const passed = Number(m[1]);
    const failed = Number(m[2]);
    expect(failed).toBe(0);
    expect(passed).toBeGreaterThanOrEqual(24);
  }, 35_000);
});
