/**
 * [W1110 A127] Pin tests — security-gate path resolution + logger fallback trail.
 *
 * Two catches at the head of src/tool-handlers/security-gate.js degraded invisibly:
 *   (a) `require("../runtime/logger")` failing fell back to `console` via a bare
 *       assignment — a console-only build was indistinguishable from a real one.
 *   (b) `require("../runtime/paths")` failing silently MOVED the security-audit
 *       and integrity-baseline directory to `<dataDir>/securityAudit` (or a
 *       CWD-relative "./securityAudit" when dataDir was unset). captureIntegrityBaseline()
 *       then writes the baseline into the phantom dir and a later boot (where paths
 *       loads fine) reports `no_baseline` — anti-tamper quietly switching itself off.
 *
 * Fail-open is INTENTIONAL and must not change (same fallback path, no throw, no
 * retry). These tests pin the observability that was added and prove the fail-open
 * contract is byte-identical:
 *
 *   1. healthy load  → status inactive, count 0, code null  (no false alarm)
 *   2. paths throws  → status active + count 1 + MODULE_NOT_FOUND + debug trail
 *   3. paths throws  → verifyIntegrity() no_baseline carries pathFallback.active
 *                      and the resolved baselinePath (the two states are now distinct)
 *   4. paths throws  → captureIntegrityBaseline() still writes to
 *                      <dataDir>/securityAudit/integrity_baseline.json (fail-open kept)
 *   5. revert guard  → the old silent `catch (e) { logger = console; }` one-liner is gone
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const require2 = createRequire(import.meta.url);
const SRC = path.join(__dirname, "..", "..");
const GATE = path.join(SRC, "tool-handlers", "security-gate.js");
const gate = require2("../../tool-handlers/security-gate.js");

// Runs the module in a child process with runtime/paths + runtime/logger poisoned,
// then drives whichever real prototype method the caller asks for.
function runDegraded(body, tmpDir) {
  const script = `
    const Module = require("module");
    const orig = Module._load;
    Module._load = function (request) {
      if (request === "../runtime/paths" || request === "../runtime/logger") {
        const e = new Error("simulated missing module: " + request);
        e.code = "MODULE_NOT_FOUND";
        throw e;
      }
      return orig.apply(this, arguments);
    };
    const m = require(${JSON.stringify(GATE)});
    const T = function () {};
    m.applySecurityGateMixin(T);
    const self = Object.create(T.prototype);
    self.dataDir = ${JSON.stringify(tmpDir)};
    self.auditLog = [];
    self._isDevBuild = false;
    self._computeFileHash = () => "deadbeefdeadbeef";
    const out = { status: m.getSecurityPathFallbackStatus() };
    ${body}
    process.stdout.write("JSON:" + JSON.stringify(out));
  `;
  const raw = execFileSync(process.execPath, ["-e", script], {
    timeout: 120000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const line = raw.split("\n").find((l) => l.startsWith("JSON:"));
  return { out: JSON.parse(line.slice(5)), raw };
}

describe("W1110 A127 — security-gate path fallback trail", () => {
  it("A127-1 healthy load keeps the status clean (no false alarm)", () => {
    const s = gate.getSecurityPathFallbackStatus();
    expect(s.active).toBe(false);
    expect(s.count).toBe(0);
    expect(s.code).toBe(null);
    expect(s.at).toBe(null);
  });

  it("A127-2 paths throws → counted, tagged, and traced to the log sink exactly once", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a127-"));
    const { out, raw } = runDegraded("", tmp);
    expect(out.status.active).toBe(true);
    expect(out.status.count).toBe(1);
    expect(out.status.code).toBe("MODULE_NOT_FOUND");
    expect(typeof out.status.at).toBe("string");
    // both heads degrade loudly now
    expect(raw).toContain("runtime/logger unavailable");
    expect(raw).toContain("security paths fallback engaged");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("A127-3 no_baseline now distinguishes 'never captured' from 'filed in the fallback dir'", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a127-"));
    const { out } = runDegraded("out.result = self.verifyIntegrity();", tmp);
    expect(out.result.status).toBe("no_baseline");
    expect(out.result.pathFallback.active).toBe(true);
    expect(out.result.pathFallback.code).toBe("MODULE_NOT_FOUND");
    expect(out.result.baselinePath).toBe(path.join(tmp, "securityAudit", "integrity_baseline.json"));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("A127-4 fail-open contract unchanged: baseline still lands in <dataDir>/securityAudit", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a127-"));
    const { out } = runDegraded("out.baseline = self.captureIntegrityBaseline();", tmp);
    const target = path.join(tmp, "securityAudit", "integrity_baseline.json");
    expect(fs.existsSync(target)).toBe(true);
    const written = JSON.parse(fs.readFileSync(target, "utf8"));
    expect(Object.keys(written).length).toBeGreaterThanOrEqual(1);
    expect(out.status.active).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("A127-5 revert guard: the silent logger one-liner cannot come back unnoticed", () => {
    const src = fs.readFileSync(GATE, "utf8");
    expect(src).not.toMatch(/catch\s*\(e\)\s*\{\s*logger\s*=\s*console;\s*\}/);
    expect(src).toContain("runtime/logger unavailable");
    expect(src).toContain("security paths degraded");
    expect(src).toContain("[expected|non-fatal]");
    expect(typeof gate.getSecurityPathFallbackStatus).toBe("function");
  });
});
