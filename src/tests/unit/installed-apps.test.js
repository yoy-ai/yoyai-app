"use strict";
/**
 * installed-apps — the machine's app inventory behind the user-situation registry.
 *
 * Contract:
 *   1. returns a sorted, de-duplicated list of app names (no .app suffix)
 *   2. caches for 10 minutes; invalidate() forces a re-scan
 *   3. never throws — a missing directory is dropped, not fatal
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const APPS = path.join(__dirname, "../../runtime/sdk/installed-apps.js");

function fresh() {
  delete require.cache[require.resolve(APPS)];
  return require(APPS);
}

describe("installed-apps — machine app inventory", () => {
  it("returns a sorted array of names without the .app suffix", () => {
    const m = fresh();
    const names = m.listInstalledApps();
    expect(Array.isArray(names)).toBe(true);
    if (names.length > 1) {
      const sorted = names.slice().sort((a, b) => a.localeCompare(b));
      expect(names).toEqual(sorted);
    }
    expect(names.every((n) => typeof n === "string" && n.length > 0)).toBe(true);
    expect(names.some((n) => n.toLowerCase().endsWith(".app"))).toBe(false);
  });

  it("caches the scan — a second call does not hit the filesystem again", () => {
    const m = fresh();
    const spy = vi.spyOn(fs, "readdirSync");
    m.listInstalledApps();
    const first = spy.mock.calls.length;
    m.listInstalledApps();
    expect(spy.mock.calls.length).toBe(first); // no re-scan
    m.invalidate();
    m.listInstalledApps();
    expect(spy.mock.calls.length).toBeGreaterThan(first); // re-scanned after invalidate
    spy.mockRestore();
  });

  it("never throws when a directory cannot be read", () => {
    const m = fresh();
    const spy = vi.spyOn(fs, "readdirSync").mockImplementation(() => {
      throw new Error("EACCES");
    });
    try {
      expect(() => m.listInstalledApps()).not.toThrow();
      expect(m.listInstalledApps()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("is bounded by MAX_APPS (a huge directory cannot blow the prompt)", () => {
    const m = fresh();
    const spy = vi
      .spyOn(fs, "readdirSync")
      .mockImplementation(() =>
        Array.from({ length: 500 }, (_, i) => ({
          name: "App" + i + ".app",
          isDirectory: () => true,
          isSymbolicLink: () => false,
        })),
      );
    try {
      const names = m.listInstalledApps();
      expect(names.length).toBeLessThanOrEqual(m.MAX_APPS);
    } finally {
      spy.mockRestore();
    }
  });

  it("scans the machine's Application directories on macOS", () => {
    const src = fs.readFileSync(APPS, "utf8");
    expect(src).toContain('"/Applications"');
    expect(src).toContain('path.join(home, "Applications")');
    expect(src).toContain("APPS_TTL_MS = 10 * 60 * 1000");
  });

  it("os.homedir() is used (not a hardcoded user path)", () => {
    const src = fs.readFileSync(APPS, "utf8");
    expect(src).toContain("os.homedir()");
    expect(src).not.toContain("/Users/andyliteco");
    expect(typeof os.homedir()).toBe("string");
  });
});
