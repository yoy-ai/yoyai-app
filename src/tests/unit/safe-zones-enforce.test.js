// #990 parity — the file-op safe-zone guard must be ENFORCEABLE.
// Behavioural on probeSafeZones (sliced out of executor-execute-family.js, no Electron)
// plus a structural pin that executeTool HONOURS the returned block.
import { describe, it, expect } from "vitest";
const path = require("path");
const fs = require("fs");

const SRC = path.join(process.cwd(), "src/tool-handlers/executor-execute-family.js");

function loadProbe({ allowed, mode, throwOnValidate }) {
  const src = fs.readFileSync(SRC, "utf8");
  const start = src.indexOf("function probeSafeZones");
  const end = src.indexOf("// ── Repeat-guard", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const block = src.slice(start, end);
  const warns = [];
  const logger = { warn: (m) => warns.push(String(m)) };
  const logError = () => {};
  const extractToolPath = (a) => {
    if (!a || typeof a !== "object") return null;
    for (const k of ["path", "file_path", "filePath", "file", "filename"]) {
      if (typeof a[k] === "string") return a[k];
    }
    return null;
  };
  const fakeSZ = {
    validateFileAccess: () => {
      if (throwOnValidate) throw new Error("boom");
      return { allowed };
    },
  };
  const req = (p) => (String(p).includes("safe-zones") ? fakeSZ : require(p));
  const proc = { env: { YOY_SAFE_ZONES_MODE: mode } };
  const factory = new Function(
    "process",
    "require",
    "logger",
    "logError",
    "extractToolPath",
    block + "; return { probeSafeZones };",
  );
  return { probeSafeZones: factory(proc, req, logger, logError, extractToolPath).probeSafeZones, warns };
}

describe("safe-zones enforce switch (#990 parity)", () => {
  it("E1: log mode (default) lets an out-of-zone op proceed and only logs", () => {
    const { probeSafeZones, warns } = loadProbe({ allowed: false, mode: undefined });
    expect(probeSafeZones("write_file", { path: "/etc/evil" })).toBeFalsy();
    expect(warns.join(" ")).toMatch(/SAFE-ZONES:log/);
  });

  it("E2: enforce mode BLOCKS an out-of-zone op with a shaped result", () => {
    const { probeSafeZones } = loadProbe({ allowed: false, mode: "enforce" });
    const out = probeSafeZones("write_file", { path: "/etc/evil" });
    expect(out).toMatchObject({ success: false, safeZoneBlocked: true, tool: "write_file" });
    expect(String(out.error)).toMatch(/blocked/i);
  });

  it("E3: enforce mode lets an IN-zone op proceed", () => {
    const { probeSafeZones } = loadProbe({ allowed: true, mode: "enforce" });
    expect(probeSafeZones("write_file", { path: "/Users/macmini1/YOY/x" })).toBeFalsy();
  });

  it("E4: an unknown mode value falls back to log (never silently enforces)", () => {
    const { probeSafeZones } = loadProbe({ allowed: false, mode: "bogus" });
    expect(probeSafeZones("write_file", { path: "/etc/evil" })).toBeFalsy();
  });

  it("E5: a validator that throws never blocks (observability-only failure)", () => {
    const { probeSafeZones } = loadProbe({ allowed: false, mode: "enforce", throwOnValidate: true });
    expect(probeSafeZones("write_file", { path: "/etc/evil" })).toBeFalsy();
  });

  it("E6: the call site HONOURS the returned block (structural pin)", () => {
    const src = fs.readFileSync(SRC, "utf8");
    // anchor on the CALL site (const _sz = ...), not the function definition
    expect(src).toMatch(/const\s+_sz\s*=\s*probeSafeZones\(\s*toolName\s*,\s*args\s*\)/);
    expect(src).toMatch(/if\s*\(\s*_sz\s*\)\s*return\s*_sz/);
  });
});
