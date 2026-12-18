"use strict";
/**
 * W1109 silent-catch pin test — quality-gate-runner abort guards (Bible §5)
 *
 * The three census-flagged bare catches guarded _verifyAbort.abort() calls in
 * the ceiling/stall/stall-reset watchdog timers. They swallowed abort failures
 * with zero trace. The fix adds a logger.debug trail per guard — control flow
 * is UNCHANGED (non-fatal, keep original response).
 *
 * No DI seam exists to behaviorally force AbortController.abort() to throw,
 * so per lane policy (no production test hooks) this is a static contract
 * pin + module-load smoke. Contract under test:
 *  0. module loads clean (require "ai" resolves; no top-level breakage)
 *  1. zero bare silent catches remain in the file
 *  2. each of the three abort guards carries a distinct [SDK:QG] debug trail
 *  3. fail-open contract intact — outer catch stays non-fatal, keeps original
 *  4. timer-leak fix intact — finally{} still clears BOTH watchdog timers
 *  5. logger still destructured at fn scope (guards can see it)
 *
 * Lane: fix/quality-gate-abort-silent-catch (base 798f40dd0)
 */
// vitest globals:true -- describe/test/expect are injected (repo convention)
const fs = require("fs");
const path = require("path");

const SRC_PATH = path.join(__dirname, "..", "..", "runtime", "sdk", "quality-gate-runner.js");
const src = fs.readFileSync(SRC_PATH, "utf8");

describe("W1109 quality-gate-runner abort-guard silent-catch pins", () => {
  test("0. module loads clean — require('ai') resolves, exports intact", () => {
    const mod = require("../../runtime/sdk/quality-gate-runner");
    expect(typeof mod.runQualityGate).toBe("function");
  });

  test("1. zero bare silent catches — every abort guard leaves a trace", () => {
    const bare = src.match(/catch \(_\) \{\}/g) || [];
    expect(bare.length).toBe(0);
  });

  test("2. all three abort guards tagged [SDK:QG] with distinct names", () => {
    for (const guard of ["ceiling-abort", "stall-abort", "stall-reset-abort"]) {
      expect(src).toContain("[SDK:QG] " + guard + " failed (non-fatal): ");
    }
    expect((src.match(/\[SDK:QG\]/g) || []).length).toBe(3);
  });

  test("3. fail-open contract unchanged — outer catch non-fatal, keeps original", () => {
    expect(src).toContain('failed (non-fatal): " + _vgErr.message');
    expect(src).toContain("// Continue with original response — verification failure is never fatal");
  });

  test("4. timer-leak fix intact — finally{} clears BOTH watchdog timers", () => {
    expect(src).toMatch(/finally\s*\{[\s\S]*?clearTimeout\(_ceilingTimer\);[\s\S]*?clearTimeout\(_stallTimer\);/);
  });

  test("5. logger destructured at fn scope — guards can see it (node --check can't prove this)", () => {
    const head = src.split("\n").slice(0, 40).join("\n");
    expect(head).toMatch(/async function runQualityGate\(\{[\s\S]*?\blogger,/);
  });
});
