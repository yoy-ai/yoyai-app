"use strict";
/**
 * w1116 app-discovery silent-catch pins (2026-11-16 debt beat, Grace)
 * ──────────────────────────────────────────────────────────────────────────
 * ROOT CAUSE this pins: src/app-control/app-discovery-family.js carried a local
 * `warnCaught` wrapper GATED on global.YOY_DEBUG. In a production build (flag
 * unset) all four catch blocks returned early, destroying the error. A failed
 * _saveDiscovery() left _discovered unpersisted with zero trace, and the next
 * _loadSavedDiscovery() returned an empty Set — apps read as "never discovered"
 * forever, with nothing anywhere explaining why.
 *
 * The fix routes all four sites through the SHARED warn-once owner
 * (src/tools/warn-once-owner.js), called DIRECTLY from each catch: an
 * intermediate passthrough wrapper is invisible to audit-silent-catch
 * (collectFactorySinkHelpers -> forwardsToHandler -> isHandlerCall(allowTrail
 * = false)), which would keep scoring these sites SILENT.
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "app-control", "app-discovery-family.js");
const src = fs.readFileSync(FILE, "utf8");

describe("w1116 app-discovery catch trail", () => {
  test("ADP-1: all four catches call the owner (no comment-only swallow left)", () => {
    expect((src.match(/catch\s*\(/g) || []).length).toBe(4);
    expect((src.match(/_warnCaught\(/g) || []).length).toBe(4);
    // no comment-only swallow survives
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\/\*/);
  });

  test("ADP-2: the owner is the SHARED module, not a private copy", () => {
    expect(src).toMatch(/require\(\s*["']\.\.\/tools\/warn-once-owner["']\s*\)/);
    expect(src).toMatch(/makeWarnOnce/);
    // a private warned-map copy must never come back
    expect(src).not.toMatch(/\b(?:const|let|var)\s+warned\b/);
    expect(src).not.toMatch(/function\s+warnOnce\s*\(/);
  });

  test("ADP-3: anti-neutering — the catch trail is NOT debug-gated", () => {
    // the exact shape that hid these failures in production
    expect(src).not.toMatch(/if\s*\(\s*!\s*global\.YOY_DEBUG\s*\)\s*return/);
    expect(src).not.toMatch(/if\s*\(\s*global\.YOY_DEBUG\s*\)\s*console\.warn/);
  });

  test("ADP-4: bounded by execution — repeated failure warns ONCE, detail capped", async () => {
    const warns = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
    try {
      const { applyAppDiscoveryFamily } = require(FILE);
      const boom = () => {
        throw new Error("EACCES: permission denied, scandir '/Applications'");
      };
      const engine = function AppControlEngine() {};
      applyAppDiscoveryFamily(engine, {
        APP_SCAN_PATHS: { darwin: ["/Applications"] },
        SKIP_APPS: new Set(),
        fs: { existsSync: () => true, readdirSync: boom },
        path,
        logger: { debug: () => {} },
      });
      const inst = new engine();
      inst.platform = "darwin"; // the fixture must select a scan path, else the loop never runs
      inst._discovered = new Map();
      inst._methods = new Map();

      await inst._scanInstalledApps();
      await inst._scanInstalledApps();

      expect(warns.length).toBe(1); // warn-once = bounded, never spammy
      expect(warns[0]).toContain("scan failed");
      expect(warns[0].length).toBeLessThan(400); // bounded slice, no full-path dump
    } finally {
      spy.mockRestore();
    }
  });
});
