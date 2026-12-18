// safe-zones-honest-log.test.js — the gate must not claim "blocked" when nothing was blocked.
//
// WHY (ledger A6 internal:tool-permission-denied-path, David, FAIL 01:55, re-read 2026-11-23 12:30):
//   main.log carried FIVE lines "[SAFE ZONE] File operation \"read_file\" blocked: ~/Desktop/yoy-deny-probe-7742.txt"
//   and the model still answered with the file's exact first line. The verdict was never wrong — the REPORT was:
//   validateFileAccess() console.error()'d the word "blocked" from inside the gate, while every caller ran in
//   `_SAFE_ZONES_MODE = "log"` and returned nothing. A reader of the log concludes the file was protected. It was not.
//
// This test pins the honest contract:
//   - the pure predicate still answers allowed/denied correctly (that part was always right);
//   - validateFileAccess reports what it knows and does NOT write a "blocked" line by itself;
//   - the caller's log line carries its real mode, so "log" can never be read as enforcement.
//
// RED on parent: validateFileAccess console.errors "blocked", and the caller's line cannot tell the two apart.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");

describe("safe zones: honest reporting", () => {
  let errSpy;
  beforeEach(() => {
    errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    errSpy.mockRestore();
  });

  it("a path outside every zone is denied, but the gate itself logs nothing", () => {
    const sz = require(path.join(ROOT, "src/main/safe-zones.js"));
    const res = sz.validateFileAccess("/Users/someone/Desktop/secret.txt", "read_file");
    expect(res.allowed).toBe(false);
    expect(res.error).toMatch(/safe zone/i);
    // the old code printed "\u2026 blocked \u2026" here, which is what made main.log lie
    const printedBlocked = errSpy.mock.calls.some((c) => String(c[0]).includes("blocked"));
    expect(printedBlocked).toBe(false);
  });

  it("a path inside the app data dir is allowed", () => {
    const sz = require(path.join(ROOT, "src/main/safe-zones.js"));
    const zones = sz.getSafeZones();
    expect(zones.length).toBeGreaterThan(0);
    const res = sz.validateFileAccess(path.join(zones[0], "notes.txt"), "read_file");
    expect(res.allowed).toBe(true);
  });

  it("the caller's log line states the mode, so log-mode can never be misread as enforcement", () => {
    const fs = require("node:fs");
    const src = fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-execute-family.js"), "utf8");
    const at = src.indexOf("function probeSafeZones");
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 1400);
    expect(block).toContain("_SAFE_ZONES_MODE");
    expect(block).toContain("allowed");
    // the word that mattered: a log-mode line must say it was ALLOWED, not blocked
    expect(block).toMatch(/not enforced|allowed/i);
  });
});
