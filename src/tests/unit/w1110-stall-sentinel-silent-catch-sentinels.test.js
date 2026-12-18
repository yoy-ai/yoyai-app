/**
 * W1110-A39 stall-sentinel silent-catch sentinels pin test (vitest-native).
 *
 * src/tools/stall-sentinel.js had 4 census findings (EMPTY L83/L124/L139,
 * SILENT L110): all INTENTIONAL swallows — evidence reporting must never
 * crash the host tool call — but they lacked auditor-recognised intent
 * vocabulary, so the silent-catch census flagged them as unreviewed.
 * Fix is comment-only (zero behaviour change): each catch now carries an
 * in-block sentinel comment (non-fatal / expected / best-effort /
 * safe-to-ignore).
 *
 * Pins:
 *  - B1..B4: the 4 catch blocks still carry their sentinel phrases
 *    (anti-regression: reverting to bare catch {} goes red).
 *  - A1: REAL auditor subprocess reports 0 findings for this file.
 *  - C1: pass-through contract untouched — observe() returns the SAME
 *    promise object, settles inFlight, and non-watched tools pass through.
 *
 * Run: npx vitest run src/tests/unit/w1110-stall-sentinel-silent-catch-sentinels.test.js
 */
import { describe, it, expect } from "vitest";
import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..", "..", ".."); // src/tests/unit -> repo root
const SRC_FILE = path.join(REPO, "src", "tools", "stall-sentinel.js");
const AUDITOR = path.join(REPO, "scripts", "audit-silent-catch.cjs");

const src = fs.readFileSync(SRC_FILE, "utf8");

describe("W1110-A39 stall-sentinel silent-catch sentinels", () => {
  it("B1 timer-fire report guard keeps non-fatal sentinel", () => {
    expect(src).toMatch(/catch \(_\) \{\s*\/\* non-fatal by design[^\n]*safe to ignore \*\//);
  });

  it("B2 screenshot helper failure keeps expected sentinel", () => {
    expect(src).toMatch(/\/\/ expected — screenshot helper failed[^\n]*safe to ignore/);
  });

  it("B3 argHint cosmetic catch keeps best-effort sentinel", () => {
    expect(src).toMatch(/\/\* argHint is cosmetic — best-effort cleanup; safe to ignore \*\//);
  });

  it("B4 notify-channel-down catch keeps non-fatal sentinel", () => {
    expect(src).toMatch(/\/\* notify channel down[^\n]*non-fatal, expected; safe to ignore \*\//);
  });

  it("C1 observe() pass-through contract untouched", async () => {
    const factory = await import(SRC_FILE);
    const ss = factory.createStallSentinel({
      watch: new Set(["fakeTool"]),
      stallAfterMs: 50,
      logger: { warn: () => {}, error: () => {} },
      takeScreenshot: null,
      notify: null,
      now: () => 0,
      setTimeoutFn: () => 0, // never fires — handle opaque
      clearTimeoutFn: () => {},
    });
    const p = Promise.resolve("original-value");
    const observed = ss.observe("fakeTool", p, { text: "hi" });
    expect(observed).toBe(p); // SAME promise object
    expect(ss.observe("otherTool", p, {})).toBe(p); // unwatched untouched
    const v = await observed;
    expect(v).toBe("original-value"); // value passes through
    expect(ss.state.inFlight).toBe(0); // settle disarms
  });

  it("A1 real auditor subprocess: 0 findings for stall-sentinel.js", () => {
    const out = execFileSync("node", [AUDITOR], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    expect(out).not.toContain("stall-sentinel.js:");
  });
});
