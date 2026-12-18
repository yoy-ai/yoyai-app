import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import Module from "module";

/**
 * W1110-A72 — cap-watch boot: two silent fallbacks gained a bounded trail.
 *
 * Census (audit-silent-catch.cjs) flagged this file twice:
 *   SILENT src/account/deep-task-cap-watch-boot.js:51   logger require fallback
 *   EMPTY  src/account/deep-task-cap-watch-boot.js:189  electron before-quit wiring
 *
 * Why each matters (Launch Bible §5 — never silent about degrades):
 *   L51   — if runtime/logger.js fails to load, the module silently used
 *           console. Every later log.info/log.warn of the cap clock then went
 *           through console with zero trail explaining why. Fix: named error
 *           + bounded console.warn + sentinel. Fail-open kept (console).
 *   L189  — if require("electron") throws (headless/test), the before-quit
 *           hook that stops the sweeper was never registered and NOTHING was
 *           said. The sweep kept running armed until process exit. Fix:
 *           named error + bounded log.warn + sentinel. Fail-open kept.
 *
 * Both fixes are trail-only: zero behavior change. These tests pin that.
 */

const SRC = path.resolve(__dirname, "../../account/deep-task-cap-watch-boot.js");
const BOOT_KEY = require.resolve("../../account/deep-task-cap-watch-boot.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");

const MIN = 60 * 1000;

function newCounter() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-a72-"));
  return new DeepTaskCounter({
    storePath: path.join(dir, "ledger.json"),
    dailyLimit: 5,
    maxTaskDurationMs: 20 * MIN,
    maxActionsPerTask: 150,
  });
}

/** Single owner for a fresh boot module: cache-bust then load. */
function loadBoot() {
  delete require.cache[BOOT_KEY];
  return require("../../account/deep-task-cap-watch-boot.js");
}

/** Single owner for the warn-capturing logger both catch tests inject. */
function newLog() {
  const warns = [];
  return {
    warns,
    warn(m) {
      warns.push(String(m));
    },
    info() {},
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("W1110-A72 — silent fallbacks in cap-watch boot gained a trail", () => {
  it("A72-1 — source pins: both catches named, bounded, sentinel, fail-open intact", () => {
    const src = fs.readFileSync(SRC, "utf8");

    // Sentinel present for BOTH fixed sites.
    const sentinels = src.match(/\[W1110-A72\]/g) || [];
    expect(sentinels.length).toBeGreaterThanOrEqual(2);

    // No bare catch (_) left anywhere in the file (both old sites used it).
    expect(src).not.toMatch(/catch\s*\(_\)/);

    // Both trails are bounded (120 chars) — no unbounded error dumps.
    expect(src).toMatch(/slice\(0,\s*120\)/);

    // Fail-open semantics preserved verbatim.
    expect(src).toMatch(/logger = console;/); // L51 fallback target unchanged
    expect(src).toMatch(/app\.on\("before-quit", \(\) => watch\.stop\(\)\)/); // L189 hook unchanged

    // Trails route through warn (visibility), not debug/info. The warn call
    // and the sentinel sit on different lines of one template literal, so pin
    // each trail as a window: a warn?.( line, then the sentinel within 3 lines.
    const lines = src.split("\n");
    const trailIdx = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => /W1110-A72\]`/.test(l))
      .map(({ i }) => i);
    expect(trailIdx.length).toBe(2);
    for (const i of trailIdx) {
      const window = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
      expect(window).toMatch(/warn\?\.|console\.warn/); // L51 uses console directly
    }
  });

  it("A72-2 — logger require fails: bounded console.warn trail + module still loads (fail-open)", () => {
    // Vitest rewrites module-graph requires, so Module._resolveFilename cannot
    // intercept them here. Prove the fallback in a REAL bare node child: patch
    // resolution for runtime/logger.js, require the boot module, read stderr.
    const childScript = `
      const Module = require("module");
      const orig = Module._resolveFilename;
      Module._resolveFilename = function (request, ...rest) {
        if (String(request).includes("runtime/logger.js")) {
          throw new Error("test: logger unresolvable");
        }
        return orig.call(this, request, ...rest);
      };
      const mod = require(${JSON.stringify(SRC)});
      if (typeof mod.startDeepTaskCapWatch !== "function") throw new Error('unexpected exit code: 3');
      if (typeof mod.resolveGate !== "function") throw new Error('unexpected exit code: 4');
      process.stdout.write("LOADED");
    `;
    const res = require("child_process").spawnSync(process.execPath, ["-e", childScript], {
      encoding: "utf8",
      timeout: 20000,
    });

    // Module survived the failure — fail-open, not crash.
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("LOADED");

    // ...and it SAID something: bounded trail with the sentinel, on stderr.
    const trail = String(res.stderr)
      .split("\n")
      .find((l) => l.includes("W1110-A72]"));
    expect(trail).toBeTruthy();
    expect(trail).toContain("fail-open");
    expect(trail.length).toBeLessThan(220); // bounded: message + 120-char payload + tags
  });

  it("A72-3 — electron require fails: bounded warn trail, watch still armed and stoppable", () => {
    const { startDeepTaskCapWatch } = loadBoot();

    const origResolve = Module._resolveFilename;
    const log = newLog();

    Module._resolveFilename = function (request, ...rest) {
      if (String(request) === "electron") {
        throw new Error("test: no electron (headless)");
      }
      return origResolve.call(this, request, ...rest);
    };

    let watch;
    try {
      watch = startDeepTaskCapWatch({ counter: newCounter(), logger: log });
    } finally {
      Module._resolveFilename = origResolve;
    }

    // Boot succeeded despite no electron — fail-open.
    expect(watch).toBeTruthy();

    // The degrade was voiced, bounded, sentinel-tagged.
    const trail = log.warns.find((w) => w.includes("W1110-A72]"));
    expect(trail).toBeTruthy();
    expect(trail).toContain("before-quit hook not registered");
    expect(trail.length).toBeLessThan(220);

    // The clock itself works and can be stopped by hand.
    expect(typeof watch.sweep).toBe("function");
    expect(() => watch.stop()).not.toThrow();
    expect(() => watch.stop()).not.toThrow(); // idempotent
  });

  it("A72-4 — healthy path: zero sentinel noise on the injected logger", () => {
    const { startDeepTaskCapWatch } = loadBoot();

    const log = newLog();
    const watch = startDeepTaskCapWatch({
      counter: newCounter(),
      logger: log,
      sweepOnBoot: false,
    });

    expect(watch).toBeTruthy();
    // No degrade happened → no trail. The fix must not cry wolf.
    expect(log.warns.filter((w) => w.includes("W1110-A72]"))).toHaveLength(0);
    watch.stop();
  });
});
