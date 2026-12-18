"use strict";
/**
 * Single-owner Playwright launch fallback — pins the fresh-install fix.
 * ─────────────────────────────────────────────────────────────────────
 * ROOT CAUSE (2026-12-12 audit): YOY ships no Playwright browsers and has no
 * post-install hook, so on a fresh install every `pw.chromium.launch()` threw
 * "browserType.launch: Executable doesn't exist at …". Measured here: 13/13 real
 * `web_agent_start` attempts died on that one error.
 *
 * These tests drive launchChromium() with a FAKE pw whose error text is the
 * REAL text captured from playwright 1.63.0 on this machine, so the regex is
 * pinned to what Playwright actually emits, not to a guess.
 */
const path = require("path");

const MODULE = path.join(__dirname, "..", "..", "tools", "playwright-launch.js");

// Verbatim first line of the real error (playwright 1.63.0, macOS arm64, no browsers installed).
const REAL_MISSING =
  "browserType.launch: Executable doesn't exist at /Users/x/Library/Caches/ms-playwright/" +
  "chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell";

function fresh() {
  delete require.cache[require.resolve(MODULE)];
  const m = require(MODULE);
  m.__resetForTests();
  return m;
}

/** A fake Playwright: bundled launch throws `bundledError` (or returns fakeBrowser). */
function fakePw({ bundledError, fakeBrowser, onLaunch } = {}) {
  const calls = [];
  return {
    calls,
    chromium: {
      async launch(opts) {
        calls.push(opts);
        if (onLaunch) return onLaunch(opts, calls.length);
        if (bundledError && !opts.executablePath) throw bundledError;
        return fakeBrowser || { close: async () => {}, version: () => "fake" };
      },
    },
  };
}

const missingErr = () => new Error(REAL_MISSING);

describe("playwright-launch — ONE owner for every Chromium launch", () => {
  it("exports the owner and its test hooks", () => {
    const m = fresh();
    expect(typeof m.launchChromium).toBe("function");
    expect(typeof m.__trail).toBe("function");
    expect(typeof m.__resetForTests).toBe("function");
  });

  it("uses the bundled Chromium untouched when it is installed (no fallback, no warning)", async () => {
    const m = fresh();
    const pw = fakePw({ fakeBrowser: { tag: "bundled" } });
    const out = await m.launchChromium(pw, { headless: true, args: ["--x"] });
    expect(out.tag).toBe("bundled");
    expect(pw.calls).toHaveLength(1);
    // options are passed through exactly — the owner must not rewrite a working launch
    expect(pw.calls[0]).toEqual({ headless: true, args: ["--x"] });
    expect(m.__trail().used).toBe(0);
  });

  it("falls back to a browser on disk when the bundled Chromium is missing", async () => {
    const m = fresh();
    const pw = fakePw({ bundledError: missingErr() });
    const out = await m.launchChromium(pw, { headless: true, args: ["--x"] });
    expect(out).toBeTruthy();
    // 1st call = bundled (failed), 2nd = system binary with the SAME options
    expect(pw.calls).toHaveLength(2);
    expect(pw.calls[1].headless).toBe(true);
    expect(pw.calls[1].args).toEqual(["--x"]);
    expect(typeof pw.calls[1].executablePath).toBe("string");
    expect(pw.calls[1].executablePath.length).toBeGreaterThan(3);
    expect(m.__trail().used).toBe(1);
    expect(m.__trail().lastExecutable).toBe(pw.calls[1].executablePath);
  });

  it("matches the REAL 'Executable doesn't exist' text Playwright emits", async () => {
    const m = fresh();
    // If this ever fails, Playwright changed its wording and the fallback is dead
    // on a fresh install — fix the regex in _isMissingExecutableError().
    const pw = fakePw({ bundledError: missingErr() });
    await m.launchChromium(pw, { headless: true });
    expect(pw.calls.length).toBe(2);
  });

  it("NEVER swaps a caller-supplied executablePath for a different browser", async () => {
    const m = fresh();
    const pw = fakePw({
      onLaunch: () => {
        throw missingErr();
      },
    });
    let caught;
    try {
      await m.launchChromium(pw, { headless: true, executablePath: "/nonexistent/x/Chrome" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(caught.code).toBe("YOY_BROWSER_NOT_FOUND");
    // says which path, so the user can act — and only ONE launch was attempted
    expect(caught.message).toContain("/nonexistent/x/Chrome");
    expect(pw.calls).toHaveLength(1);
    expect(m.__trail().used).toBe(0);
  });

  it("passes an UNRELATED launch error through untouched (no fallback, no rewrite)", async () => {
    const m = fresh();
    const unrelated = "Target page, context or browser has been closed";
    const pw = fakePw({
      onLaunch: () => {
        throw new Error(unrelated);
      },
    });
    let caught;
    try {
      await m.launchChromium(pw, { headless: true });
    } catch (e) {
      caught = e;
    }
    expect(caught.message).toBe(unrelated);
    expect(caught.code).toBeUndefined();
    expect(pw.calls).toHaveLength(1);
    expect(m.__trail().used).toBe(0);
  });

  it("reports BOTH causes when the system browser also refuses to start", async () => {
    const m = fresh();
    const pw = fakePw({
      onLaunch: (opts, n) => {
        if (n === 1) throw missingErr();
        throw new Error("second-cause-visible");
      },
    });
    let caught;
    try {
      await m.launchChromium(pw, { headless: true });
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe("YOY_BROWSER_LAUNCH_FAILED");
    // neither cause is hidden behind the other
    expect(caught.message).toContain("Executable doesn't exist");
    expect(caught.message).toContain("second-cause-visible");
  });

  it("gives a typed, actionable error when NO browser exists anywhere", async () => {
    const m = fresh();
    const pw = fakePw({ bundledError: missingErr() });
    // no system browser on disk
    const finder = require(path.join(__dirname, "..", "..", "tools", "cdp-chrome-finder.js"));
    const spy = vi.spyOn(finder, "findChromeBinary").mockReturnValue(null);
    const fs = require("fs");
    const exSpy = vi.spyOn(fs, "existsSync").mockReturnValue(false);
    let caught;
    try {
      await m.launchChromium(pw, { headless: true });
    } catch (e) {
      caught = e;
    } finally {
      spy.mockRestore();
      exSpy.mockRestore();
    }
    expect(caught.code).toBe("YOY_BROWSER_NOT_FOUND");
    expect(caught.message).toMatch(/playwright install chromium/i);
    expect(pw.calls).toHaveLength(1);
  });

  it("rejects a missing Playwright module with a typed error", async () => {
    const m = fresh();
    let caught;
    try {
      await m.launchChromium(null, {});
    } catch (e) {
      caught = e;
    }
    expect(caught.code).toBe("YOY_PLAYWRIGHT_MISSING");
  });

  it("all three real launch sites go through the owner (no raw pw.chromium.launch left)", () => {
    const fs = require("fs");
    const dir = path.join(__dirname, "..", "..", "tools");
    for (const f of ["web-browser-agent-session.js", "web-browser-agent-tasks.js", "web-browser-agent-tools.js"]) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      expect(src).toMatch(/require\(["']\.\/playwright-launch["']\)/);
      expect(src).not.toMatch(/\bpw\.chromium\.launch\(/);
    }
  });
});
