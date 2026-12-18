/**
 * [W1110 A92 11:33] abort-gate.js silent-catch pins — fail-first lane eric-1133.
 *
 * The two guard catches in abort-gate.js had empty catch bodies:
 *   1. blockedToolResult's logger.warn fallback — if the logger is down the
 *      gate fell SILENT, recreating the exact P3-136 blind spot (148 fleet
 *      rows unattributed because the abort source was untraceable).
 *   2. stepHitAbortGate's malformed-step guard — swallowing silently hid why
 *      P3-179's evidence reader returned false (Fay 2026-11-01 storm shape).
 *
 * Contract pinned here: the verdict/return semantics are UNCHANGED; each
 * failure path now leaves one bounded stderr trail via console.warn.
 */
"use strict";

const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "../../..");
const gate = require(path.join(ROOT, "src/runtime/sdk/abort-gate"));
const logger = require(path.join(ROOT, "src/runtime/logger"));

// Single owner for "capture warnings while fn runs": swaps console.warn (and
// optionally logger.warn), restores both in finally, returns what console saw.
// A92-1/-3 each carried a private copy of the swap + a suite-wide beforeEach.
function captureWarns(stubLoggerWarn, fn) {
  const origConsole = console.warn;
  const origLogger = logger.warn;
  const seen = [];
  console.warn = (...a) => seen.push(a.map(String).join(" "));
  if (stubLoggerWarn) logger.warn = stubLoggerWarn;
  try {
    fn(seen);
  } finally {
    console.warn = origConsole;
    logger.warn = origLogger;
  }
  return seen;
}

describe("A92 abort-gate silent-catch — bounded trail, unchanged verdicts", () => {
  it("A92-1: logger.warn failing still blocks with the correct verdict + stderr trail", () => {
    const conWarns = captureWarns(
      () => {
        throw new Error("log shipper down");
      },
      () => {
        const r = gate.blockedToolResult("no_progress_watchdog", false, "shell_exec");
        expect(r.aborted).toBe(true);
        expect(r.abortReason).toBe("no_progress_watchdog");
        expect(r.error).toContain("the user did not stop this turn");
      },
    );
    expect(
      conWarns.some((m) => m.includes("ABORT GATE") && m.includes("shell_exec") && m.includes("log shipper down")),
    ).toBe(true);
  });

  it("A92-2: malformed step returns false (no accidental stop) WITH a trail", () => {
    const evil = {
      get toolResults() {
        throw new Error("poisoned getter");
      },
    };
    const conWarns = captureWarns(null, () => {
      expect(gate.stepHitAbortGate(evil)).toBe(false);
    });
    expect(conWarns.some((m) => m.includes("P3-179") && m.includes("poisoned getter"))).toBe(true);
  });

  it("A92-3: healthy path stays quiet (trail is failure-only)", () => {
    const seen = [];
    const conWarns = captureWarns(
      (m) => seen.push(String(m)),
      () => {
        gate.blockedToolResult("user_stop", false, "read_file");
      },
    );
    expect(seen.length).toBe(1); // logger.warn path
    expect(conWarns.length).toBe(0); // NO console fallback
  });

  it("A92-4: anti-regression — no bare silent catch remains in abort-gate.js", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/runtime/sdk/abort-gate.js"), "utf8");
    // [#960-d re-anchor 2026-12-09] abort-gate.js +1L — one new abort reason string
    // ("no_progress_watchdog_busy") in the reason list; no catch is touched. Same change per C771 刀3.
    expect(/catch\s*\(_\)\s*\{\s*\}/.test(src)).toBe(false);
  });
});
