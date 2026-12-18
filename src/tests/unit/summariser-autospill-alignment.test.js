/**
 * Regression: Tool Output Summariser must not fight P1 AUTO-SPILL (0adf2cfb).
 * Before fix: threshold 2000 (pre-autospill era) ate the 2000–6000 chars that
 * auto-spill deliberately passes through IN FULL — including spill pointers —
 * forcing re-fetch loops (HQ self-audit-2026 waste cluster, 2026-10-11).
 * Rules locked in:
 *   1. threshold must be 6000 (== autospill passthrough boundary)
 *   2. outputs carrying a spill pointer must NEVER be summarised
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "../../tool-executor.js");

describe("summariser ⇄ auto-spill alignment", () => {
  const src =
    fs.readFileSync(SRC, "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(__dirname, "../../tool-handlers/executor-execute-family.js"), "utf8"); // [AME C499] summariser band -> mixin; alignment pin follows

  it("threshold is 6000 (matches auto-spill passthrough, not legacy 2000)", () => {
    expect(src).toContain("MAX_TOOL_OUTPUT = 6000");
    expect(src).not.toContain("MAX_TOOL_OUTPUT = 2000");
  });

  it("spill-pointer outputs are exempted from summarisation", () => {
    expect(src).toContain('!outputText.includes("OUTPUT TRUNCATED FOR DISPLAY")');
  });

  it("guard sits inside the summariser block, not somewhere unrelated", () => {
    const idx = src.indexOf("MAX_TOOL_OUTPUT = 6000");
    const blockStart = src.lastIndexOf("Tool Output Summariser", idx);
    expect(blockStart).toBeGreaterThan(-1);
    expect(idx).toBeGreaterThan(blockStart);
  });

  it("auto-spill passthrough boundary in file-ops-tools is still 6000 (pair intact)", () => {
    const fops = fs.readFileSync(path.resolve(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), "utf8"); // [AME C592] auto-spill boundary moved verbatim
    expect(fops).toContain("<= 6000");
    expect(fops).toContain("OUTPUT TRUNCATED FOR DISPLAY");
  });
});
