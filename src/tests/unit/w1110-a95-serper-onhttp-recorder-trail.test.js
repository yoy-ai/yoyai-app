/**
 * W1110-A95 — serper-search onHttp recorder silent-catch trail
 *
 * The D30-F001 telemetry forward (onHttp) is wrapped in a catch so a broken
 * recorder can never break the search — correct. But the old empty catch meant
 * that when the health-cache recorder itself failed, a 429/401 dead key was
 * never parked and silently retried on EVERY query, with zero trail. The fix
 * keeps the catch (telemetry isolation intact) and adds one bounded
 * logger.debug trail, matching the file's L107/L136 conventions.
 *
 * Contract pinned here (require-cache patching per w1110-a14 house style —
 * vi.doMock does not intercept this CJS require chain):
 *   A95-1  recorder failure leaves a logger.debug trail with the error message
 *   A95-2  trail is bounded — no stringify, no stack
 *   A95-3  healthy recorder: invoked, never triggers the trail
 *   A95-4  anti-regression — no empty catch left in serper-search.js
 *   A95-5  module surface lock (single export, no interop default)
 *
 * Re-pin (C975, 2026-11-13): 5527cc302 (W1110-A96, landed in main) moved this
 * trail to console.debug — logger.debug is YOY_DEBUG-gated and invisible in
 * production (A94/A96 precedent) — and catch (_) -> catch (e) so e.message is
 * available. Same bounded contract; A95-1/2/3 re-pinned to the landed shape
 * (console.debug spy, per a96 rig). A95-4/A95-5 unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const SRC_PATH = path.join(__dirname, "..", "..", "..", "src", "tools", "serper-search.js");
const LOGGER_PATH = path.join(__dirname, "..", "..", "..", "src", "runtime", "logger.js");
const SAFEFETCH_PATH = path.join(__dirname, "..", "..", "..", "src", "tools", "safe-fetch.js");

function patchModule(absPath, exportsObj) {
  delete require.cache[require.resolve(absPath)];
  require.cache[require.resolve(absPath)] = {
    id: absPath,
    filename: absPath,
    loaded: true,
    exports: exportsObj,
  };
}

function loadFreshSerper() {
  delete require.cache[require.resolve(SRC_PATH)];
  return require(SRC_PATH);
}

describe("W1110-A95 serper-search onHttp recorder trail", () => {
  let loggerDebug;

  beforeEach(() => {
    loggerDebug = vi.fn();
    patchModule(LOGGER_PATH, {
      debug: loggerDebug,
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    });
    patchModule(SAFEFETCH_PATH, {
      wrap: () => async () => ({
        ok: true,
        status: 429,
        json: async () => ({ organic: [{ title: "t", link: "https://x", snippet: "s" }] }),
      }),
    });
  });

  it("A95-1: recorder failure leaves a bounded console.debug trail; search results still returned", async () => {
    const lines = [];
    const spy = vi.spyOn(console, "debug").mockImplementation((...a) => lines.push(a));
    try {
      const { searchSerper } = loadFreshSerper();
      const onHttp = vi.fn(() => {
        throw new Error("health-cache write failed");
      });
      const results = await searchSerper("q", "key", 10, onHttp);
      expect(onHttp).toHaveBeenCalledWith(429);
      const call = lines.find((a) => String(a[0]).includes("recorder failed"));
      expect(call).toBeTruthy();
      expect(String(call[0])).toContain("Serper");
      expect(call[1]).toBe("health-cache write failed");
      // telemetry failure never breaks the search — organic results still come back
      expect(Array.isArray(results)).toBe(true);
      expect(results[0].source).toBe("serper");
    } finally {
      spy.mockRestore();
    }
  });

  it("A95-2: trail is bounded — no stringify, no stack dump", () => {
    const src = fs.readFileSync(SRC_PATH, "utf8");
    // re-pin C975: 5527cc302 (A96) moved the trail to console.debug + catch (e)
    const catchIdx = src.indexOf("catch (e)");
    expect(catchIdx).toBeGreaterThan(-1);
    const catchBlock = src.slice(catchIdx, catchIdx + 600);
    expect(catchBlock).toContain("console.debug");
    expect(catchBlock).toContain("e && e.message");
    expect(catchBlock).toContain("recorder failed");
    expect(catchBlock).not.toContain("stringify");
    expect(catchBlock).not.toContain(".stack");
  });

  it("A95-3: healthy recorder is invoked and never triggers the trail", async () => {
    const lines = [];
    const spy = vi.spyOn(console, "debug").mockImplementation((...a) => lines.push(a));
    try {
      const { searchSerper } = loadFreshSerper();
      const onHttp = vi.fn();
      await searchSerper("q", "key", 10, onHttp);
      expect(onHttp).toHaveBeenCalledWith(429); // status comes from the patched fetch
      const trail = lines.find((a) => String(a[0]).includes("recorder failed"));
      expect(trail).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("A95-4: anti-regression — no empty catch left in serper-search.js", () => {
    const src = fs.readFileSync(SRC_PATH, "utf8");
    // strip comments, then an empty catch must not exist
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(/catch\s*\([^)]*\)\s*\{\s*\}/.test(noComments)).toBe(false);
  });

  it("A95-5: module surface lock", () => {
    const mod = loadFreshSerper();
    expect(Object.keys(mod).sort()).toEqual(["searchSerper"]);
    expect(typeof mod.searchSerper).toBe("function");
  });
});
