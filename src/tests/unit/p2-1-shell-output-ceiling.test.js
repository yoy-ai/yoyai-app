/**
 * P2-1 — shell output ceiling: stop reporting a byte-limit as a broken command.
 *
 * Fleet shape this closes: a command that is healthy but verbose (npm install,
 * `find /`, big JSON) exceeded exec's 4MB capture ceiling, the child was stopped,
 * and every byte already produced was dropped on the floor. The model saw a
 * generic "command failed" and re-ran the identical line — the 63x/month
 * round-trip class tracked in the PC-automation ledger under P2-1.
 *
 * Contract pinned here:
 *   1. Wiring exists in the engine (source guard) and the ceiling is env-tunable.
 *   2. `isBufferOverflow` recognises the real Node error shapes and nothing else.
 *   3. `buildOverflowResult` reports PARTIAL output as success, not failure.
 *   4. Kill switch restores the legacy 4MB ceiling and opaque behaviour.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const ENGINE = path.join(ROOT, "src/tool-handlers/shell-exec-engine-family.js");
const MOD = require("../../runtime/shell-buffer-overflow");

describe("P2-1 — shell output ceiling", () => {
  it("engine wires the guard (source regression guard)", () => {
    const src = fs.readFileSync(ENGINE, "utf8");
    expect(src).toContain("shell-buffer-overflow");
    expect(src).toContain("resolveMaxBufferBytes()");
    expect(src).toContain("isBufferOverflow(error)");
    // the old hard-coded 4MB literal must be gone
    expect(src).toContain("maxBuffer: resolveMaxBufferBytes()");
    expect(src).not.toContain("maxBuffer: 1024 * 1024 * 4,");
  });

  it("detects the real Node error shapes only", () => {
    expect(MOD.isBufferOverflow({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" })).toBe(true);
    expect(MOD.isBufferOverflow({ code: "ENOBUFS" })).toBe(true);
    expect(MOD.isBufferOverflow({ message: "stdout maxBuffer length exceeded" })).toBe(true);
    // must not swallow unrelated failures
    expect(MOD.isBufferOverflow(null)).toBe(false);
    expect(MOD.isBufferOverflow({ code: 1, message: "exit 1" })).toBe(false);
    expect(MOD.isBufferOverflow({ code: "ENOENT", message: "spawn bash ENOENT" })).toBe(false);
    expect(MOD.isBufferOverflow({ message: "maxBuffer is a config field we mention" })).toBe(false);
  });

  it("reports partial output as success with an actionable note", () => {
    const big = "A".repeat(20000) + "TAIL-MARKER";
    const res = MOD.buildOverflowResult({ stdout: big, stderr: "", limitMb: 32, command: "npm install" });
    expect(res.success).toBe(true);
    expect(res.stdout).toContain("PARTIAL");
    expect(res.stdout).toContain("TAIL-MARKER"); // tail preserved — tracebacks end there
    expect(res.stdout.length).toBeLessThan(big.length); // display is bounded
    expect(res.overflow.limitMb).toBe(32);
    expect(res.overflow.truncated).toBe(true);
    expect(res.note).toMatch(/NOT a command failure/);
    expect(res.note).toMatch(/redirect the output to a file/);
    expect(res.note).toContain("[cmd] npm install");
  });

  it("short partial output is returned whole (no fake truncation banner)", () => {
    const res = MOD.buildOverflowResult({ stdout: "short partial", limitMb: 4 });
    expect(res.success).toBe(true);
    expect(res.stdout).toBe("short partial");
    expect(res.overflow.truncated).toBe(false);
  });

  it("ceiling default is 32MB, env-tunable, clamped, legacy when disabled", () => {
    expect(MOD.resolveMaxBufferMb({})).toBe(32);
    expect(MOD.resolveMaxBufferMb({ YOY_SHELL_MAXBUFFER_MB: "64" })).toBe(64);
    expect(MOD.resolveMaxBufferMb({ YOY_SHELL_MAXBUFFER_MB: "1" })).toBe(4); // floor
    expect(MOD.resolveMaxBufferMb({ YOY_SHELL_MAXBUFFER_MB: "9999" })).toBe(256); // ceiling
    expect(MOD.resolveMaxBufferMb({ YOY_SHELL_MAXBUFFER_MB: "abc" })).toBe(32); // junk → default
    // kill switch: legacy 4MB, guard off
    expect(MOD.isOverflowGuardDisabled({ YOY_DISABLE_SHELL_OVERFLOW_GUARD: "1" })).toBe(true);
    expect(MOD.resolveMaxBufferMb({ YOY_DISABLE_SHELL_OVERFLOW_GUARD: "1" })).toBe(4);
    expect(MOD.resolveMaxBufferBytes({ YOY_DISABLE_SHELL_OVERFLOW_GUARD: "1" })).toBe(4 * 1024 * 1024);
  });
});
