/**
 * MS Store cert regression (2026-10-26) — policy 10.1.1.11 "On Device Tiles":
 * Store reviewers kept seeing electron-builder's placeholder tile.
 *
 * WHY
 * ---
 * electron-builder's AppxTarget resolves custom tile art from
 * <buildResources>/appx (i.e. `build/appx`) via getResource(undefined, "appx"),
 * and the AppxManifest it emits hard-codes these file names:
 *
 *     assets\StoreLogo.png  assets\Square150x150Logo.png
 *     assets\Square44x44Logo.png  assets\Wide310x150Logo.png
 *     assets\LargeTile.png  assets\SmallTile.png
 *     assets\SplashScreen.png  assets\BadgeLogo.png
 *
 * Any name it cannot find silently falls back to the bundled SampleAppx.*
 * placeholder (vendorAssetsForDefaultAssets in AppxTarget.js) — so the package
 * still builds and still ships a grey placeholder. Nothing fails, nothing warns.
 *
 * This test is the missing alarm: the 8 slots must exist with the exact names
 * the manifest references, at the exact pixel sizes, or Store review fails again.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const APPX = path.join(ROOT, "build", "appx");

/** Manifest slot -> required pixel size (Microsoft tile asset spec). */
const SLOTS = {
  "StoreLogo.png": [50, 50],
  "Square150x150Logo.png": [150, 150],
  "Square44x44Logo.png": [44, 44],
  "Wide310x150Logo.png": [310, 150],
  "LargeTile.png": [310, 310],
  "SmallTile.png": [71, 71],
  "SplashScreen.png": [620, 300],
  "BadgeLogo.png": [24, 24],
};

/** Read width/height straight from the PNG IHDR chunk — no image dependency. */
function pngSize(file) {
  const b = fs.readFileSync(file);
  expect(b.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const files = fs.existsSync(APPX) ? fs.readdirSync(APPX) : [];
/** Mirrors isDefaultAssetIncluded() in AppxTarget.js: substring match. */
const included = (name) => files.some((f) => f.includes(name.replace(/\.png$/, "")));

describe("MS cert 10.1.1.11: Appx tile assets must replace the placeholder", () => {
  it("build/appx exists and is not empty (otherwise: placeholder shipped)", () => {
    expect(fs.existsSync(APPX)).toBe(true);
    expect(files.length).toBeGreaterThan(0);
  });

  it("every manifest slot has an asset with the exact required name", () => {
    const missing = Object.keys(SLOTS).filter((n) => !fs.existsSync(path.join(APPX, n)));
    expect(missing).toEqual([]);
  });

  it("every manifest slot is visible to AppxTarget's substring matcher", () => {
    const notMatched = Object.keys(SLOTS).filter((n) => !included(n));
    expect(notMatched).toEqual([]);
  });

  it("every manifest slot has the correct pixel dimensions", () => {
    const wrong = [];
    for (const [name, [w, h]] of Object.entries(SLOTS)) {
      const p = path.join(APPX, name);
      if (!fs.existsSync(p)) {
        wrong.push(`${name}: missing`);
        continue;
      }
      const [aw, ah] = pngSize(p);
      if (aw !== w || ah !== h) wrong.push(`${name}: ${aw}x${ah} != ${w}x${h}`);
    }
    expect(wrong).toEqual([]);
  });

  it("provides scale variants so makepri builds a real resources.pri", () => {
    // isScaledAssetsProvided() only fires on ".scale-" / ".targetsize-" names;
    // without it electron-builder skips makepri entirely.
    expect(files.some((f) => f.includes(".scale-"))).toBe(true);
    expect(files.some((f) => f.includes(".targetsize-"))).toBe(true);
    for (const stem of ["Square44x44Logo", "Square150x150Logo", "StoreLogo", "Wide310x150Logo"]) {
      for (const s of [100, 125, 150, 200, 400]) {
        expect(files).toContain(`${stem}.scale-${s}.png`);
      }
    }
  });

  it("ships no stale/unreferenced tile names that would be dead weight", () => {
    // AppxTarget references LargeTile.png, not Square310x310Logo.png; a file the
    // manifest never points at is payload-only and hides real coverage gaps.
    expect(files.filter((f) => f.startsWith("Square310x310Logo"))).toEqual([]);
    expect(files.filter((f) => f.startsWith("LockScreenLogo"))).toEqual([]);
  });
});
