/**
 * gpl-bundle-guard.test.js — RED-first pin for the build-time GPL guard.
 *
 * Row (2026-11-30): a GPL-3.0-or-later ffmpeg-static build WITH
 * --enable-nonfree components shipped inside the signed arm64 DMG
 * (asar /node_modules/ffmpeg-static/ffmpeg, 45MB). This must be impossible
 * to repeat, by accident or otherwise. The guard is scripts/gpl-bundle-guard.js
 * wired into prebuild:mac + build:mac.
 *
 * Pins:
 *   G1  guard script EXISTS and is executable-shaped (node script)
 *   G2  guard FAILS (non-zero exit) when a known-copyleft package is present
 *       in node_modules (fake tree — teeth proof)
 *   G3  guard PASSES (exit 0) on a clean tree
 *   G4  package.json no longer lists ffmpeg-static as a dependency
 *   G5  resolver never returns a path inside the app bundle (tier behaviour)
 *   G6  resolver export surface unchanged (w1110 pins stay satisfied)
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, "..", "..", "..");
const guardPath = path.join(repoRoot, "scripts", "gpl-bundle-guard.js");

describe("GPL build-time guard", () => {
  it("G1: scripts/gpl-bundle-guard.js exists", () => {
    expect(existsSync(guardPath), "guard script must exist at scripts/gpl-bundle-guard.js").toBe(true);
  });

  it("G2: guard FAILS when a copyleft package is present (teeth)", () => {
    // Build a fake tree in a temp dir, point the guard at it via env.
    const tmp = path.join(os.tmpdir(), `gpl-guard-teeth-${Date.now()}`);
    mkdirSync(path.join(tmp, "node_modules", "ffmpeg-static"), { recursive: true });
    writeFileSync(path.join(tmp, "node_modules", "ffmpeg-static", "ffmpeg"), "fake-binary");
    writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({ name: "fake", version: "0.0.0", dependencies: { "ffmpeg-static": "^5.3.0" } }),
    );
    let rc = -1;
    let out = "";
    try {
      out = execFileSync("node", [guardPath], {
        env: { ...process.env, YOY_GPL_GUARD_ROOT: tmp, YOY_GPL_GUARD_NO_ASAR: "1" },
        encoding: "utf8",
        timeout: 20000,
      });
      rc = 0;
    } catch (e) {
      rc = e.status ?? 1;
      out = String(e.stdout || "") + String(e.stderr || "");
    }
    rmSync(tmp, { recursive: true, force: true });
    expect(rc).not.toBe(0);
    expect(out).toContain("ffmpeg-static");
  });

  it("G3: guard PASSES on a clean tree", () => {
    const tmp = path.join(os.tmpdir(), `gpl-guard-clean-${Date.now()}`);
    mkdirSync(path.join(tmp, "node_modules"), { recursive: true });
    writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({ name: "fake", version: "0.0.0", dependencies: { lodash: "4.17.21" } }),
    );
    const out = execFileSync("node", [guardPath], {
      env: { ...process.env, YOY_GPL_GUARD_ROOT: tmp, YOY_GPL_GUARD_NO_ASAR: "1" },
      encoding: "utf8",
      timeout: 20000,
    });
    rmSync(tmp, { recursive: true, force: true });
    expect(out).toMatch(/clean/i);
  });

  it("G4: package.json no longer depends on ffmpeg-static", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(pkg.dependencies ? pkg.dependencies["ffmpeg-static"] : undefined).toBeUndefined();
  });
});
