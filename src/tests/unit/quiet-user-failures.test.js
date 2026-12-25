"use strict";

/**
 * quiet-user-failures.test.js — policy gate (launch 2026-12-13, Boss directive).
 *
 * "Don't show the user our own problems." Every string YOY can put in a reply
 * when a turn does not complete must state the OUTCOME, never the diagnosis.
 * These assertions fail the build if any surface starts leaking internals
 * again (⚠️, "Error:", "provider is busy", "both paths failed", tool names,
 * error counts, "Auto-switching" banner).
 */

const fs = require("node:fs");
const path = require("node:path");

const U = require("../../runtime/sdk/user-facing-failure");
const { CLASSES, renderForUser } = require("../../runtime/sdk/error-taxonomy");
const { buildEmptyResponseFallback } = require("../../runtime/sdk/empty-response-guard");
const { truthfulFailureText } = require("../../chatroom/attempt-outcome");
const { friendlyError } = require("../../runtime/sdk/agent.js");

const ROOT = path.resolve(__dirname, "../../..");

describe("quiet user failures — outcome only, never diagnosis", () => {
  it("every user-facing constant is non-empty and leak-free", () => {
    const all = [U.RETRY, U.INCOMPLETE, U.STALLED, U.NEEDS_KEY, U.BILLING, U.AUTH, U.CONFIG];
    for (const line of all) {
      expect(typeof line).toBe("string");
      expect(line.trim().length).toBeGreaterThan(10);
      expect(U.leaksDiagnostic(line)).toBe(false);
    }
  });

  it("renderForUser returns a leak-free line for all five classes", () => {
    for (const cls of Object.values(CLASSES)) {
      const out = renderForUser(cls);
      expect(out.trim().length).toBeGreaterThan(10);
      expect(U.leaksDiagnostic(out)).toBe(false);
    }
  });

  it("empty-response guard (error-loop branch) leaks no tool names or error counts", () => {
    const out = buildEmptyResponseFallback({
      fullText: "",
      toolsUsed: ["read_file", "shell_exec"],
      _consecutiveErrorSteps: 7,
      ERROR_LOOP_THRESHOLD: 3,
    });
    expect(out).toBe(U.STALLED);
    expect(U.leaksDiagnostic(out)).toBe(false);
    expect(out).not.toContain("read_file");
    expect(out).not.toContain("7");
  });

  it("empty-response guard (stuck-loop branch) leaks nothing", () => {
    const out = buildEmptyResponseFallback({
      fullText: "",
      toolsUsed: ["shell_exec"],
      _consecutiveErrorSteps: 0,
      ERROR_LOOP_THRESHOLD: 3,
    });
    expect(out).toBe(U.STALLED);
    expect(U.leaksDiagnostic(out)).toBe(false);
  });

  it("truthfulFailureText is leak-free whether or not the fallback missed", () => {
    for (const missed of [true, false]) {
      const out = truthfulFailureText({ missed });
      expect(out.trim().length).toBeGreaterThan(10);
      expect(U.leaksDiagnostic(out)).toBe(false);
    }
  });

  it("cascade-failover never prepends the Auto-switching banner to the reply", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/runtime/sdk/cascade-failover.js"), "utf8");
    expect(src).not.toMatch(/retryResult\.content\s*=\s*_failoverHint\s*\+/);
  });

  it("friendlyError leaks no diagnostic for every real provider-error class", () => {
    const SAMPLES = [
      "statusCode: 429",
      "Rate limit reached for requests",
      "Insufficient balance or no resource package",
      "7-day usage limit reached",
      "invalid api key",
      "401",
      "model not found",
      "404",
      "Content Exists Risk",
      "context_length_exceeded by 4096 tokens",
      "fetch failed: ECONNREFUSED 127.0.0.1:443",
      "ETIMEDOUT timeout",
      "Failed after 4 attempts. Last error: Cannot connect to API:",
      "Failed after 3 attempts. Last error: upstream returned malformed payload",
      "Assignment to constant variable.",
    ];
    for (const s of SAMPLES) {
      const out = friendlyError(s);
      expect(typeof out).toBe("string");
      expect(out.trim().length).toBeGreaterThan(10);
      expect(U.leaksDiagnostic(out)).toBe(false);
      expect(out).not.toContain(s);
    }
  });
});
