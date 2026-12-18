/**
 * Repeat-guard — loop-breaker regression tests
 *
 * Bug being locked down (E4/E5 audit): the agent repeated the SAME tool+args
 * call up to 136× in a row with zero progress (photo discovery scans, render
 * retries, shell typo re-tries). Every repeat burned a full LLM round-trip.
 *
 * These tests assert:
 *   1. Three identical consecutive failures trip the guard.
 *   2. A success resets the streak (progress is always allowed).
 *   3. Different arguments are tracked independently (no false positives).
 *   4. The central tool dispatch (tool-executor.js) actually wires it in.
 */
const { describe, it, expect } = global;
const fs = require("fs");
const path = require("path");

const { RepeatGuard } = require(path.join(__dirname, "..", "..", "runtime", "loop-engine", "repeat-guard.js"));

const FAIL = { success: false, output: "boom" };
const OK = { success: true, output: "yay" };

describe("repeat-guard — identical failing call breaker", () => {
  it("does not trip before the threshold", () => {
    const g = new RepeatGuard({ threshold: 3 });
    const args = { a: 1 };
    g.record("shell_exec", args, FAIL);
    g.record("shell_exec", args, FAIL);
    expect(g.preCheck("shell_exec", args).tripped).toBe(false);
    expect(g.preCheck("shell_exec", args).count).toBe(2);
  });

  it("trips after 3 identical consecutive failures", () => {
    const g = new RepeatGuard({ threshold: 3 });
    const args = { cmd: "ls" };
    for (let i = 0; i < 3; i++) g.record("shell_exec", args, FAIL);
    const pre = g.preCheck("shell_exec", args);
    expect(pre.tripped).toBe(true);
    expect(pre.count).toBe(3);
  });

  it("a success resets the streak (progress always allowed)", () => {
    const g = new RepeatGuard({ threshold: 3 });
    const args = { cmd: "ls" };
    for (let i = 0; i < 3; i++) g.record("shell_exec", args, FAIL);
    expect(g.preCheck("shell_exec", args).tripped).toBe(true);
    g.record("shell_exec", args, OK);
    expect(g.preCheck("shell_exec", args).tripped).toBe(false);
    expect(g.preCheck("shell_exec", args).count).toBe(0);
  });

  it("tracks different arguments independently (no false positives)", () => {
    const g = new RepeatGuard({ threshold: 3 });
    g.record("t", { n: 1 }, FAIL);
    g.record("t", { n: 2 }, FAIL);
    g.record("t", { n: 3 }, FAIL);
    // A never-before-seen args set must NOT be blocked.
    expect(g.preCheck("t", { n: 99 }).tripped).toBe(false);
  });

  it("argument key order does not affect the fingerprint", () => {
    const g = new RepeatGuard({ threshold: 3 });
    g.record("x", { a: 1, b: 2 }, FAIL);
    g.record("x", { b: 2, a: 1 }, FAIL);
    g.record("x", { a: 1, b: 2 }, FAIL);
    expect(g.preCheck("x", { b: 2, a: 1 }).tripped).toBe(true);
  });

  it("different tools with identical args do not cross-contaminate", () => {
    const g = new RepeatGuard({ threshold: 3 });
    const args = { same: true };
    for (let i = 0; i < 3; i++) g.record("toolA", args, FAIL);
    expect(g.preCheck("toolA", args).tripped).toBe(true);
    expect(g.preCheck("toolB", args).tripped).toBe(false);
  });

  it("reset() clears all tracked state", () => {
    const g = new RepeatGuard({ threshold: 3 });
    for (let i = 0; i < 3; i++) g.record("t", { a: 1 }, FAIL);
    g.reset();
    expect(g.preCheck("t", { a: 1 }).tripped).toBe(false);
    expect(g.stats().tracked).toBe(0);
  });

  it("never throws on hostile input", () => {
    const g = new RepeatGuard({ threshold: 3 });
    const circular = {};
    circular.self = circular;
    expect(() => g.record("t", circular, FAIL)).not.toThrow();
    expect(() => g.preCheck("t", undefined)).not.toThrow();
    expect(() => g.record("t", null, { success: undefined })).not.toThrow();
  });
});

describe("repeat-guard — central dispatch wiring (source guard)", () => {
  const EXEC = path.join(__dirname, "..", "..", "tool-executor.js");

  it("tool-executor wires the shared repeat-guard into executeTool", () => {
    const src =
      fs.readFileSync(EXEC, "utf8") +
      fs.readFileSync(path.join(__dirname, "..", "..", "tool-handlers", "executor-execute-family.js"), "utf8"); // [AME C499] pin follows executeTool family into the mixin
    expect(src).toContain("loop-engine/repeat-guard");
    expect(src).toContain("_repeatGuard.preCheck");
    expect(src).toContain("_repeatGuard.record");
    expect(src).toContain("BLOCKED by repeat-guard");
  });

  it("harness-generator routes to CDP only when launchable (not port-only)", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "app-control", "harness-generator.js"), "utf8");
    expect(src).toContain("if (!(await cdp.isAvailable())) return null;");
    expect(src).toContain("cdp.ensureChromeWithDebug()");
  });

  it("cdp-browser auto-dismisses blocking JS dialogs", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "tools", "cdp-browser.js"), "utf8");
    // [AME C51] dialog auto-dismiss moved verbatim to cdp-session.js (getCDPClient)
    const session = fs.readFileSync(path.join(__dirname, "..", "..", "tools", "cdp-session.js"), "utf8");
    expect(session).toContain("javascriptDialogOpening");
    expect(session).toContain("handleJavaScriptDialog");
    expect(src).toContain("ensureChromeWithDebug,");
  });

  it("app-control normalises action aliases", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "app-control", "index.js"), "utf8");
    expect(src).toContain("ACTION_ALIASES");
    expect(src).toContain('js: "execute_js"');
    expect(src).toContain('url: "navigate"');
  });
});
