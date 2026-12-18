"use strict";
/**
 * [AME 2026-11-09 21:40] relay-scheduled-logging — the scheduler's audit trail
 * must never die silently.
 *
 * Before: all four catches in the family were empty (`catch (_) {}`). When
 * appendFileSync failed (ENOSPC / EACCES / log path replaced by a directory)
 * the scheduler kept firing with zero audit trail and zero trace of why.
 *
 * Contract pinned here:
 *   1. diag()/execLog() NEVER throw, even when the injected fs is hostile.
 *   2. A real append failure is REPORTED exactly once per code (warn-once),
 *      and the report carries the error CODE only — never err.message
 *      (paths / channel tokens, D26-F001).
 *   3. ENOENT on stat/unlink is the normal first-fire state → no noise.
 *   4. Distinct-code reporting is hard-capped (no unbounded growth).
 *   5. exec failures are attributed to the exec code, not the diag code.
 */
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");

const MOD = path.resolve(__dirname, "../../chatroom/relay-scheduled-logging.js");
const { makeSchedLoggers } = require(MOD);

function err(code, message) {
  const e = new Error(message || "boom");
  e.code = code;
  return e;
}

// Minimal fs double: behaviour is scripted per test.
function makeFs(overrides = {}) {
  return {
    statSync: () => ({ size: 0 }),
    unlinkSync: () => {},
    renameSync: () => {},
    appendFileSync: () => {},
    ...overrides,
  };
}

let stderrLines;
let stderrWrite;

beforeEach(() => {
  stderrLines = [];
  stderrWrite = process.stderr.write;
  process.stderr.write = (chunk) => {
    stderrLines.push(String(chunk));
    return true;
  };
});

afterEach(() => {
  process.stderr.write = stderrWrite;
});

describe("sched-log failure reporting", () => {
  test("append failure is reported once (warn-once), code only, never throws", () => {
    let calls = 0;
    const fs = makeFs({
      appendFileSync: () => {
        calls += 1;
        throw err("ENOSPC", "no space left on device at /Users/boss/secret");
      },
    });
    const { diag, __schedLogFailureReport } = makeSchedLoggers({ fs });

    expect(() => diag("first fire")).not.toThrow();
    expect(() => diag("second fire")).not.toThrow();
    expect(calls).toBe(2);

    const out = stderrLines.join("");
    expect(out).toContain("sched_diag_append");
    expect(out).toContain("ENOSPC");
    // Redaction: no message text, no absolute paths, no user info.
    expect(out).not.toContain("/Users/");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("no space left");
    // Exactly one line for two failures — warn-once per code.
    expect(stderrLines).toHaveLength(1);

    const report = __schedLogFailureReport();
    expect(report.counts.sched_diag_append).toBe(2);
    expect(report.codesReported).toBe(1);
  });

  test("exec log failure is attributed to exec, not diag", () => {
    const fs = makeFs({
      appendFileSync: () => {
        throw err("EACCES");
      },
    });
    const { execLog, __schedLogFailureReport } = makeSchedLoggers({ fs });

    expect(() => execLog("ran task")).not.toThrow();
    expect(stderrLines.join("")).toContain("sched_exec_append");
    expect(stderrLines.join("")).not.toContain("sched_diag_append");
    expect(__schedLogFailureReport().counts.sched_exec_append).toBe(1);
  });

  test("missing log file (ENOENT) is the normal first-fire state — no noise", () => {
    const fs = makeFs({
      statSync: () => {
        throw err("ENOENT");
      },
    });
    const { diag, __schedLogFailureReport } = makeSchedLoggers({ fs });

    expect(() => diag("first ever fire")).not.toThrow();
    expect(stderrLines).toHaveLength(0);
    const report = __schedLogFailureReport();
    expect(report.codesReported).toBe(0);
    expect(report.counts).toEqual({});
  });

  test("a broken stat is reported (rotation caps would otherwise stop applying)", () => {
    const fs = makeFs({
      statSync: () => {
        throw err("EPERM");
      },
    });
    const { diag, __schedLogFailureReport } = makeSchedLoggers({ fs });

    expect(() => diag("x")).not.toThrow();
    expect(stderrLines.join("")).toContain("sched_log_rotate_stat");
    expect(__schedLogFailureReport().counts.sched_log_rotate_stat).toBe(1);
  });

  test("rotation rename failure is reported and the append still happens", () => {
    let appended = 0;
    const fs = makeFs({
      statSync: () => ({ size: 2 * 1024 * 1024 }), // over the 1MB cap
      renameSync: () => {
        throw err("EACCES");
      },
      appendFileSync: () => {
        appended += 1;
      },
    });
    const { diag, __schedLogFailureReport } = makeSchedLoggers({ fs });

    expect(() => diag("post-rotation")).not.toThrow();
    expect(appended).toBe(1);
    expect(stderrLines.join("")).toContain("sched_log_rotate_rename");
    expect(__schedLogFailureReport().counts.sched_log_rotate_rename).toBe(1);
  });

  test("distinct-code reporting is hard-capped (a hostile fs cannot grow it)", () => {
    let n = 0;
    const fs = makeFs({
      statSync: () => ({ size: 2 * 1024 * 1024 }),
      unlinkSync: () => {},
      renameSync: () => {},
      appendFileSync: () => {
        n += 1;
        const e = new Error("x");
        e.code = "E" + n; // a new code every call
        throw e;
      },
    });
    const { diag, __schedLogFailureReport } = makeSchedLoggers({ fs });

    for (let i = 0; i < 20; i += 1) expect(() => diag("fire " + i)).not.toThrow();

    const report = __schedLogFailureReport();
    expect(report.counts.sched_diag_append).toBe(20);
    expect(report.codeCap).toBe(8);
    // ONE code (sched_diag_append) — cap is about distinct codes, and the same
    // code never reprints. So the cap assertion is on emitted lines.
    expect(stderrLines.length).toBeLessThanOrEqual(1);
  });

  test("the reporter itself failing is counted, never thrown", () => {
    const fs = makeFs({
      appendFileSync: () => {
        throw err("ENOSPC");
      },
      statSync: () => ({ size: 0 }),
    });
    const { diag, __schedLogFailureReport } = makeSchedLoggers({ fs });

    const realWrite = process.stderr.write;
    process.stderr.write = () => {
      throw new Error("stderr is a broken pipe");
    };
    try {
      expect(() => diag("x")).not.toThrow();
    } finally {
      process.stderr.write = realWrite;
    }
    expect(__schedLogFailureReport().guardFailures).toBe(1);
  });
});
