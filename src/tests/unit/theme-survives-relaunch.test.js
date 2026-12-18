// theme-survives-relaunch.test.js — defect #350: the theme you chose must be the theme you come back to.
//
// WHY (2026-11-23 05:10). applyTheme() writes the CSS variables AND localStorage["YOY-theme"], but nothing read that key at
// startup, so a chosen theme survived until quit and then silently reverted. A user reads that once as "my settings don't
// save" and stops trusting the Settings tab.
//
// RED on parent: src/renderer/js/theme-boot.js does not exist there, so this file cannot load the module and fails before
// any assertion runs — which is the honest red for "the boot half is missing".

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const BOOT = path.join(ROOT, "src/renderer/js/theme-boot.js");
const TAIL = path.join(ROOT, "src/renderer/js/index-tail.js");
const HTML = path.join(ROOT, "src/renderer/index.html");

const { applyStoredTheme, KEY } = require(BOOT);

function fakeStorage(map) {
  return { getItem: (k) => (k in map ? map[k] : null) };
}

describe("theme persistence — boot half (#350)", () => {
  it("applies the stored theme and reports which one", () => {
    const applied = [];
    const got = applyStoredTheme(fakeStorage({ [KEY]: "dark" }), (t) => applied.push(t));
    expect(applied).toEqual(["dark"]);
    expect(got).toBe("dark");
  });

  it("does nothing when nothing was ever chosen", () => {
    const applied = [];
    const got = applyStoredTheme(fakeStorage({}), (t) => applied.push(t));
    expect(applied).toEqual([]);
    expect(got).toBe(null);
  });

  it("survives a storage that throws (locked keychain / private mode)", () => {
    const throwing = {
      getItem() {
        throw new Error("access denied");
      },
    };
    expect(() => applyStoredTheme(throwing, () => {})).not.toThrow();
    expect(applyStoredTheme(throwing, () => {})).toBe(null);
  });

  it("the writer and the reader agree on the key", () => {
    const tail = fs.readFileSync(TAIL, "utf8");
    expect(tail).toContain(`localStorage.setItem("${KEY}"`);
  });

  it("index.html loads the boot half after the file that defines applyTheme", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const tailAt = html.indexOf("js/index-tail.js");
    const bootAt = html.indexOf("js/theme-boot.js");
    expect(tailAt).toBeGreaterThan(-1);
    expect(bootAt).toBeGreaterThan(tailAt);
  });
});
