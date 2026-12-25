// [guard-drift re-anchor 2026-12-20d] src/tool-handlers/executor-tail-family.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
/**
 * [P3-30 2026-10-27 fleet audit] A failed tool call must never be recorded as
 * `error: undefined`.
 *
 * Fleet evidence (6h window, Brian + DavidParker):
 *   run_tests                  ×2  → failure-log row with NO error field
 *   request_user_confirmation  ×1  → failure-log row with NO error field
 *   empty-error bucket         ×2  → same signature
 * The row is the ONLY durable record an engineer (or the self-improvement loop)
 * gets after the fact; `undefined` there means the failure is unreproducible
 * knowledge. Root cause: handlers signal failure with `success:false` plus a
 * shape-specific payload (`output`, `approved:false`, `failCode`) and only some
 * of them set `error`. tool-telemetry copied `result.error` verbatim.
 *
 * Fixed at the chokepoint (`_failureReason`) so every tool is covered, plus the
 * run_tests arm itself now returns an explicit, actionable error (the agent
 * previously got raw runner text with no headline reason and re-called it).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { execSync } from "child_process";

const ROOT = path.resolve(__dirname, "../../..");
const telemetry = require(path.join(ROOT, "src/tool-telemetry.js"));
const { applyExecutorTailFamily } = require(path.join(ROOT, "src/tool-handlers/executor-tail-family.js"));

// Single owner for the npm-availability signal: the probe failure is reported
// (bounded — one line, no stack) instead of swallowed, so a skipped arm is
// explainable from the CI log rather than silently absent.
const HAS_NPM = (() => {
  try {
    execSync("npm --version", { stdio: "ignore" });
    return true;
  } catch (err) {
    console.error("[p3-30] npm probe failed, npm-backed pins skipped: " + (err && err.message));
    return false;
  }
})();

// Single owner for "may this arm run here?". Both npm-backed arms below used to
// inline `(HAS_NPM && process.platform !== "win32" ? it : it.skip)` plus the
// SAME TODO comment, so the skip was duplicated knowledge with no single place
// to fix it. The reason now rides on the test title, where the runner prints it,
// instead of sitting in a comment nobody sees on CI.
const NPM_ARM_SKIP = HAS_NPM ? "win32: npm output shape differs" : "npm unavailable";
const npmArmIt = (name, fn, timeout) =>
  HAS_NPM && process.platform !== "win32"
    ? it(name, fn, timeout)
    : it.skip(`${name} — skipped (${NPM_ARM_SKIP})`, fn, timeout);

// Local fixture for the executor-tail family ONLY.
// Deliberately not named `makeExecutor`: 13 test files each define their own
// makeExecutor with a different mixin/signature/return shape, so the shared
// name (a) implied a shared fixture that does not exist and (b) made every one
// of them read as copy-paste drift to debt-scan.py's dup_name signal.
function makeTailFamilyExecutor() {
  function TE() {}
  applyExecutorTailFamily(TE, { _yoyPyBin: () => "python3" });
  const inst = new TE();
  inst._activePids = new Set();
  inst._abortSignal = null;
  return inst;
}

describe("P3-30 _failureReason: never undefined, always actionable", () => {
  const reason = telemetry._failureReason;

  it("is exported from tool-telemetry", () => {
    expect(typeof reason).toBe("function");
  });

  it("passes a real error string through unchanged", () => {
    expect(reason({ success: false, error: "boom" })).toBe("boom");
  });

  it("uses .message for Error instances (never '[object Object]')", () => {
    expect(reason({ success: false, error: new Error("kaput") })).toBe("kaput");
  });

  it("survives a circular error object without throwing", () => {
    const e = { message: "" };
    e.self = e;
    const out = reason({ success: false, error: e, failCode: "X9" });
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
  });

  it("run_tests shape (passed/failed + output, no error) explains the counts", () => {
    const out = reason({
      success: false,
      command: "npx vitest run",
      passed: 12,
      failed: 3,
      output: "FAIL src/a.test.js\n  ✕ does the thing",
    });
    expect(out).toMatch(/failed=3/);
    expect(out).toMatch(/passed=12/);
    expect(out).not.toMatch(/undefined/);
  });

  it("approved:false (request_user_confirmation) says the user declined", () => {
    const out = reason({ approved: false });
    expect(out).toMatch(/declined/);
    expect(out).toMatch(/approved:false/);
  });

  it("blocked calls name the guard", () => {
    expect(reason({ blocked: true })).toMatch(/Blocked/);
    expect(reason({ blocked: true, error: "" })).toMatch(/Blocked/);
  });

  it("bare output tail is quoted when nothing else exists", () => {
    const out = reason({ success: false, output: "line1\nline2\nfatal: nope" });
    expect(out).toMatch(/fatal: nope/);
  });

  it("null / non-object results still produce a sentence", () => {
    expect(reason(null)).toMatch(/no result object/i);
    expect(reason(undefined)).toMatch(/no result object/i);
    expect(reason("nope")).toMatch(/bare string/);
  });

  it("unknown shape names the keys + failCode (copy-pasteable for debugging)", () => {
    const out = reason({ success: false, failCode: "E_SHAPE", weird: 1 });
    expect(out).toMatch(/failCode=E_SHAPE/);
    expect(out).toMatch(/result keys:/);
  });
});

// Single owner for "run this assertion against a throwaway YOY_DATA_DIR".
// Both captureFailurePacket tests below used to inline the same five-step
// scaffold (mkdtemp -> save env -> set env -> cache-bust require -> restore+rm),
// so a leak in the restore path had two independent places to rot. The
// cache-bust exists because DATA_DIR is resolved lazily on first use.
function withFailureLog(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prev = process.env.YOY_DATA_DIR;
  process.env.YOY_DATA_DIR = dir;
  try {
    delete require.cache[require.resolve(path.join(ROOT, "src/tool-telemetry.js"))];
    return fn(require(path.join(ROOT, "src/tool-telemetry.js")), dir);
  } finally {
    if (prev === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Single owner for "parse the newest failure-log row written under dir".
function lastFailureRow(dir) {
  const log = path.join(dir, "system", "failure-log.jsonl");
  expect(fs.existsSync(log)).toBe(true);
  return JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").pop());
}

describe("P3-30 captureFailurePacket: the written row is never blank", () => {
  it("writes a non-empty error for a success:false payload with no error field", () => {
    withFailureLog("p330-", (fresh, dir) => {
      fresh.captureFailurePacket(
        "run_tests",
        { dirPath: "/tmp/x" },
        { success: false, passed: 0, failed: 2, output: "FAIL a\nFAIL b" },
        42,
      );
      const row = lastFailureRow(dir);
      expect(typeof row.error).toBe("string");
      expect(row.error.length).toBeGreaterThan(0);
      expect(row.error).not.toBe("undefined");
      expect(row.errorSynthesized).toBe(true);
      expect(row.toolName).toBe("run_tests");
    });
  });

  it("keeps errorSynthesized:false when the handler supplied a real error", () => {
    withFailureLog("p330b-", (fresh, dir) => {
      fresh.captureFailurePacket("git_status", {}, { success: false, error: "git_status failed: nope" }, 1);
      const row = lastFailureRow(dir);
      expect(row.error).toBe("git_status failed: nope");
      expect(row.errorSynthesized).toBe(false);
    });
  });
});

describe("P3-30 run_tests: a failing run returns a reason, not just stdout", () => {
  npmArmIt(
    "failed>0 → success:false + explicit error naming the counts",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p330c-"));
      try {
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({
            name: "p330-fixture",
            version: "1.0.0",
            scripts: {
              test: "node -e \"console.log('1 passed, 2 failed'); throw new Error('fatal guard: this test cannot run');\"",
            },
          }),
        );
        const te = makeTailFamilyExecutor();
        const r = await te._caseGitTestsFamily("run_tests", { dirPath: dir });
        expect(r.success).toBe(false);
        expect(typeof r.error).toBe("string");
        expect(r.error).toMatch(/run_tests failed/);
        expect(r.error).toMatch(/2 test\(s\) failed/);
        expect(r.failed).toBe(2);
        expect(r.passed).toBe(1);
        expect(r.exitCode).toBe(1);
        expect(telemetry._failureReason(r)).not.toMatch(/undefined/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    60000,
  );

  npmArmIt(
    "clean run → success:true and no error field",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p330d-"));
      try {
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({
            name: "p330-fixture-ok",
            version: "1.0.0",
            scripts: { test: "node -e \"console.log('4 passed, 0 failed')\"" },
          }),
        );
        const te = makeTailFamilyExecutor();
        const r = await te._caseGitTestsFamily("run_tests", { dirPath: dir });
        expect(r.success).toBe(true);
        expect(r.error).toBeUndefined();
        expect(r.passed).toBe(4);
        expect(r.exitCode).toBe(0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    60000,
  );

  it("missing directory still short-circuits with a clear error", async () => {
    const te = makeTailFamilyExecutor();
    const r = await te._caseGitTestsFamily("run_tests", {
      dirPath: path.join(os.tmpdir(), "definitely-not-here-p330"),
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Directory not found/);
  });
});

describe("P3-30 source guards (regression shape)", () => {
  const tel = fs.readFileSync(path.join(ROOT, "src/tool-telemetry.js"), "utf8");
  const tail = fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-tail-family.js"), "utf8");

  it("telemetry no longer copies result.error verbatim", () => {
    expect(tel).not.toMatch(/error:\s*result\?\.error,?$/m);
    expect(tel).toMatch(/_failureReason\(result\)/);
  });

  it("record() no longer calls .substring on a possibly non-string error", () => {
    expect(tel).not.toMatch(/result\?\.error\?\.substring/);
  });

  it("run_tests arm returns an explicit error on the failure path", () => {
    expect(tail).toMatch(/run_tests failed: \$\{_why\}/);
    expect(tail).toMatch(/exitCode/);
  });
});
