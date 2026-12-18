/**
 * p28-u001 â€” CDP unified lane: registry-first browser discovery lock
 *
 * Contract under test (src/tools/cdp-chrome-finder.js findChromeBinary):
 *   1. REGISTRY-FIRST: resolveBrowser("./browser-registry") is consulted before
 *      any legacy hard-coded path scan. A Brave/Edge/Vivaldi executable resolved
 *      by the registry MUST be returned as-is.
 *   2. PREFERENCE ORDER: Chrome > Edge > Brave > Vivaldi > Opera > Arc > Chromium.
 *   3. FALLBACK: registry unavailable (throws / nothing installed) -> legacy
 *      platform scan still finds Chrome/Edge.
 *   4. NO LOAD-TIME CYCLE: browser-registry is a LAZY require inside the
 *      function body (r49 G8).
 *
 * Why this lock matters: 2026-10-28 P0 â€” fs/path were missing at top level, the
 * registry branch threw inside its try/catch, and discovery SILENTLY fell back
 * to the legacy Chrome/Edge-only scan for weeks. Tests = the regression net.
 *
 * House pattern: pure CJS, vitest globals injected by the runner (r49 style).
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const FINDER = path.join(REPO, "src/tools/cdp-chrome-finder.js");
const REGISTRY = path.join(REPO, "src/tools/browser-registry.js");

// Inject a fake browser-registry into the require cache BEFORE the finder's
// lazy require("./browser-registry") runs.
function injectRegistry(fakeResolve) {
  const resolved = require.resolve(REGISTRY);
  const original = require.cache[resolved];
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: { resolveBrowser: fakeResolve },
  };
  return () => {
    if (original) require.cache[resolved] = original;
    else delete require.cache[resolved];
  };
}

describe("p28-u001: CDP lane registry-first discovery lock", () => {
  let restore;

  beforeEach(() => {
    delete require.cache[require.resolve(FINDER)];
    restore = null;
  });

  afterEach(() => {
    if (restore) restore();
    delete require.cache[require.resolve(FINDER)];
  });

  it("G1 registry-first: registry-resolved Edge executable is returned verbatim", () => {
    const fakeEdge = __filename; // existsSync-guard must pass deterministically
    restore = injectRegistry((name) =>
      name === "Edge"
        ? { ok: true, browser: "Edge", key: "edge", family: "chromium", cdpCapable: true, executable: fakeEdge }
        : { ok: false, code: "NOT_INSTALLED", browser: name },
    );
    const { findChromeBinary } = require(FINDER);
    expect(findChromeBinary()).toBe(fakeEdge);
  });

  it("G2 registry-first: Brave wins when Chrome+Edge absent", () => {
    const fakeBrave = __filename; // existsSync-guard must pass deterministically
    restore = injectRegistry((name) =>
      name === "Brave"
        ? { ok: true, browser: "Brave", key: "brave", family: "chromium", cdpCapable: true, executable: fakeBrave }
        : { ok: false, code: "NOT_INSTALLED", browser: name },
    );
    const { findChromeBinary } = require(FINDER);
    expect(findChromeBinary()).toBe(fakeBrave);
  });

  it("G3 preference order: Chrome probed first, wins over Edge when both resolve", () => {
    const calls = [];
    restore = injectRegistry((name) => {
      calls.push(name);
      const me = __filename; // a real existing file -> fs.existsSync passes
      if (name === "Chrome")
        return { ok: true, browser: "Chrome", key: "chrome", family: "chromium", cdpCapable: true, executable: me };
      if (name === "Edge")
        return { ok: true, browser: "Edge", key: "edge", family: "chromium", cdpCapable: true, executable: me };
      return { ok: false, code: "NOT_INSTALLED", browser: name };
    });
    const { findChromeBinary } = require(FINDER);
    expect(findChromeBinary()).toBe(__filename);
    expect(calls[0]).toBe("Chrome");
  });

  it("G4 non-cdpCapable registry hits are never returned (Safari/Firefox)", () => {
    restore = injectRegistry((name) =>
      name === "Safari" || name === "Firefox"
        ? {
            ok: true,
            browser: name,
            family: name === "Safari" ? "safari" : "firefox",
            cdpCapable: false,
            executable: __filename,
          }
        : { ok: false, code: "NOT_INSTALLED", browser: name },
    );
    const { findChromeBinary } = require(FINDER);
    expect(findChromeBinary()).not.toBe(__filename);
  });

  it("G5 fallback: registry throws -> legacy scan, no crash", () => {
    restore = injectRegistry(() => {
      throw new Error("registry exploded");
    });
    const { findChromeBinary } = require(FINDER);
    const r = findChromeBinary();
    expect(r === null || (typeof r === "string" && r.length > 0)).toBe(true);
  });

  it("G6 no load-time cycle: loading the finder does NOT load browser-registry", () => {
    const resolvedRegistry = require.resolve(REGISTRY);
    delete require.cache[resolvedRegistry];
    delete require.cache[require.resolve(FINDER)];
    require(FINDER);
    expect(!!require.cache[resolvedRegistry]).toBe(false);
  });

  it("S1 source guard: preferred list covers all 7 chromium-family browsers", () => {
    const src = fs.readFileSync(FINDER, "utf8");
    const m = src.match(/const preferred = \[([^\]]+)\]/);
    expect(m).toBeTruthy();
    for (const name of ["Chrome", "Edge", "Brave", "Vivaldi", "Opera", "Arc", "Chromium"]) {
      expect(m[1]).toContain('"' + name + '"');
    }
  });

  it("S2 source guard: registry branch guards on ok && cdpCapable && executable && existsSync", () => {
    const src = fs.readFileSync(FINDER, "utf8");
    expect(src).toContain("r && r.ok && r.cdpCapable && r.executable && fs.existsSync(r.executable)");
    expect(src).toMatch(/const fs = require\("fs"\)/);
    expect(src).toMatch(/const path = require\("path"\)/);
  });
});
