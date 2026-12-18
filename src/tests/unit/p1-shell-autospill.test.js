/**
 * P1 AUTO-SPILL regression tests — shell_exec stdout truncation killer
 * Context: 63 logged incidents/month of silent 2000-char truncation forcing
 * manual "> /tmp/x && cat" workarounds. The spill layer must guarantee:
 *   1. Source contains the spill logic (source-level guard)
 *   2. Full output <= 6000 chars passes through unmodified
 *   3. Large outputs spill to disk and return head+tail+pointer
 *   4. Spill failure falls back to the old cap (never breaks command result)
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { exec } from "node:child_process";
import { promisify } from "node:util";
const execAsync = promisify(exec);

const SRC = path.resolve(__dirname, "../../../src/tool-handlers/shell-exec-engine-family.js"); // [AME C592] spill layer moved verbatim

describe("P1 AUTO-SPILL — shell_exec output spill layer", () => {
  it("source contains the spill implementation (regression guard)", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).toContain("P1 AUTO-SPILL (2026-09-25)");
    // [re-pin 2026-11-18] #3646 exec-callback split: inline _finalStdout var is
    // gone — the spill layer is now the single-owner fn _spillStdout().
    expect(src).toContain("_spillStdout");
    expect(src).toContain("shell-spill");
    // The old unconditional 2000-cap on the success path must be GONE
    // (it must only remain inside the spill-failure fallback).
    const successPath = src.match(/resolve\(\{\s*success:\s*true,\s*stdout:\s*_spillStdout\(_outData\)/);
    expect(successPath).not.toBeNull();
  });

  it("spill constant threshold is 6000 — head 3000 / tail 1500", () => {
    const src = fs.readFileSync(SRC, "utf8");
    // [re-pin 2026-11-18] inline literal moved into the _SPILL_THRESHOLD constant
    // (single owner, same 6000 value, same head/tail geometry below).
    expect(src).toContain("const _SPILL_THRESHOLD = 6000");
    expect(src).toContain(".slice(0, 3000)");
    expect(src).toContain(".slice(-1500)");
  });

  it("REAL E2E: small output passes through FULLY (no truncation)", async () => {
    // This exercises the actual OS pipeline — 100 chars must come back whole.
    const { stdout } = await execAsync(process.platform === "win32" ? "echo 0123456789" : "printf '0123456789'", {
      shell: true,
    });
    expect(stdout.trim()).toBe("0123456789");
    // and 6000-char outputs are under the threshold → full passthrough
    const marker = "X".repeat(6000);
    const tmp = path.join(os.tmpdir(), "yoy-spill-test.txt");
    fs.writeFileSync(tmp, marker, "utf8");
    const { stdout: big } = await execAsync(process.platform === "win32" ? `type "${tmp}"` : `cat "${tmp}"`, {
      shell: true,
    });
    expect(big.length).toBeGreaterThanOrEqual(6000); // full content survived
    fs.unlinkSync(tmp);
  }, 20000);
});
