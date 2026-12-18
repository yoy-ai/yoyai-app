/**
 * [safe-zones wiring 2026-11-07, mode: LOG-ONLY] safe-zones.js was carved out
 * of main.js (C229) and never re-wired — filesystem zone validation sat as an
 * orphan while file tools touched any path. The executor now routes every
 * path-carrying tool call through validateFileAccess in log mode (phase 1 =
 * security footprint observability; enforce is a product decision that flips
 * _SAFE_ZONES_MODE in executor-execute-family.js). These tests pin the
 * validator contract and the executor wiring shape so a future carve/merge
 * cannot silently drop it again.
 */

const assert = require("node:assert");
const path = require("path");
const fs = require("node:fs");

const MOD = path.join(__dirname, "..", "..", "main", "safe-zones.js");
const EXECUTOR_SRC = path.join(__dirname, "..", "..", "tool-handlers", "executor-execute-family.js");

const { initializeSafeZones, isPathInSafeZone, validateFileAccess, getSafeZones } = require(MOD);

describe("safe-zones validator", () => {
  test("initializeSafeZones seeds a non-empty zone list", () => {
    initializeSafeZones();
    const zones = getSafeZones();
    assert.ok(Array.isArray(zones) && zones.length > 0, "no zones seeded");
  });

  test("a path inside a zone is allowed", () => {
    initializeSafeZones();
    const zone = getSafeZones()[0];
    const inside = path.join(zone, "sub", "file.txt");
    assert.strictEqual(isPathInSafeZone(inside), true);
    assert.deepStrictEqual(validateFileAccess(inside, "write"), { allowed: true });
  });

  test("the zone root itself is allowed", () => {
    initializeSafeZones();
    assert.strictEqual(isPathInSafeZone(getSafeZones()[0]), true);
  });

  test("an outside path is blocked by validateFileAccess with an actionable error", () => {
    initializeSafeZones();
    const outside = process.platform === "win32" ? "C:\\Windows\\system32\\drivers\\etc\\hosts" : "/etc/hosts";
    const v = validateFileAccess(outside, "read");
    assert.strictEqual(v.allowed, false);
    assert.ok(v.error && v.error.includes("[SAFE ZONE]"), v.error);
    assert.ok(v.error.includes(outside), "error must name the path");
  });

  test("prefix escapes are rejected (zone-prefix + separator rule)", () => {
    initializeSafeZones();
    // [AUDIT FIX 2026-11-18, port of window-sandbox #791] zones[0] (userWorks =
    // workspace/output/<month>) now sits INSIDE the workspace-root zone added by
    // the false-alarm fix, so its "-evil" sibling is legitimately inside a
    // different zone. Pick a zone with no ancestor zone instead — the property
    // under test (string-prefix sibling rejected) is unchanged.
    const zones = getSafeZones();
    const zone = zones.find((z) => !zones.some((o) => o !== z && z.startsWith(o + path.sep)));
    assert.ok(zone, "need at least one top-level zone for the escape test");
    // "<zone>-evil" shares the string prefix but is NOT inside the zone
    const evil = zone + "-evil/secret.txt";
    assert.strictEqual(isPathInSafeZone(evil), false);
  });

  test("falsy input is not in any zone", () => {
    initializeSafeZones();
    assert.strictEqual(isPathInSafeZone(null), false);
    assert.strictEqual(isPathInSafeZone(""), false);
  });

  test("win32: differently-cased path still matches its zone", () => {
    if (process.platform !== "win32") return;
    initializeSafeZones();
    const zone = getSafeZones()[0];
    const flipped =
      zone.charAt(0) === zone.charAt(0).toUpperCase()
        ? zone.charAt(0).toLowerCase() + zone.slice(1)
        : zone.charAt(0).toUpperCase() + zone.slice(1);
    assert.strictEqual(isPathInSafeZone(path.join(flipped, "file.txt")), true);
  });
});

describe("executor safe-zones wiring (source shape)", () => {
  const src = fs.readFileSync(EXECUTOR_SRC, "utf8");

  test("executor routes path-carrying args through validateFileAccess", () => {
    assert.ok(src.includes("validateFileAccess(_p, toolName)"), "validateFileAccess call missing");
  });

  test("phase-1 log mode is explicit and does not mutate results", () => {
    // [win#990 parity 2026-11-30] Was a hardcoded `_SAFE_ZONES_MODE = "log"` constant.
    // Now it must be an env-driven resolver that DEFAULTS to log (only exactly
    // "enforce" wins), and the audit line is still emitted in both modes.
    assert.ok(src.includes("process.env.YOY_SAFE_ZONES_MODE"), "env switch missing");
    assert.ok(/===\s*"enforce"\s*\?\s*"enforce"\s*:\s*"log"/.test(src), "default-is-log resolver missing");
    assert.ok(src.includes("[SAFE-ZONES:${_SAFE_ZONES_MODE}]"), "out-of-zone log line missing");
  });
});
