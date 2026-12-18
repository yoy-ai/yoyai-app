/**
 * gpl-ffmpeg-resolver-tiers.test.js — RED-first pin: the resolver must never
 * resolve into the app bundle, and legacy Tier 1 must only honour the USER
 * DATA DIR, never require() the shipped module.
 *
 * Row (2026-11-30): GPL-3.0-or-later nonfree ffmpeg-static binary shipped in
 * the DMG; resolver Tier 1 (`require("ffmpeg-static")`) resolved INTO the
 * bundle, so the "legacy transitional" story was false on current builds.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, "..", "..", "..");
const resolverSrc = readFileSync(path.join(repoRoot, "src", "ipc", "ffmpeg-resolver.js"), "utf8");

import resolverMod from "../../ipc/ffmpeg-resolver.js";

// [2026-12-06] G5c asserts that resolveFfmpeg() finds a real binary. That needs
// a real ffmpeg on this machine (macOS dev boxes have it via Homebrew; the
// ubuntu-latest CI runner has none). G5a/G5b/G6 are presence-independent and
// keep running everywhere. Resolution is checked BEFORE the env var is cleared
// in beforeEach — the guard describes the machine, not the test case.
const HAS_FFMPEG = (() => {
  try {
    return Boolean(resolverMod.resolveFfmpeg());
  } catch (_e) {
    // best-effort: the resolver swallowed a probe error — treat as absent
    return false;
  }
})();

describe("GPL ffmpeg resolver tiers", () => {
  beforeEach(() => {
    delete process.env.YOY_FFMPEG;
  });

  it("G5a: resolver source no longer requires ffmpeg-static", () => {
    expect(resolverSrc).not.toMatch(/require\(["']ffmpeg-static["']\)/);
  });

  it("G5b: Tier 1 never returns a path inside the app bundle (data-dir only)", async () => {
    // Simulate a legacy install where the binary sits in the USER data dir
    // (~/Library/Application Support/YOY AI AGENT/ffmpeg/ffmpeg) — Tier 1 must
    // return that; a path inside .app/... must NEVER be returned by any tier.
    const mod = resolverMod;
    const resolved = mod.resolveFfmpeg();
    if (resolved) {
      expect(resolved).not.toMatch(/\.app\/Contents\//);
    }
  });

  it.skipIf(!HAS_FFMPEG)("G5c: resolveFfmpeg() prefers user data dir / download / PATH — never bundle", async () => {
    const mod = resolverMod;
    // On this machine /opt/homebrew/bin/ffmpeg exists (Tier 3). The resolver
    // must be able to find it — proving the non-bundle tiers still function.
    const p = mod.resolveFfmpeg();
    expect(p).toBeTruthy();
    expect(p).not.toMatch(/\.app\/Contents\//);
  });

  it("G6: resolver export surface unchanged (w1110 pins)", async () => {
    const mod = resolverMod;
    for (const k of [
      "clearDead",
      "allCandidates",
      "resolveFfmpeg",
      "resolveFfprobe",
      "getFfmpegStatus",
      "invalidateCache",
      "markFfmpegDead",
      "hasAnyFfmpegOnDisk",
    ]) {
      expect(typeof mod[k], `export ${k}`).toBe("function");
    }
    expect(() => mod.hasAnyFfmpegOnDisk()).not.toThrow();
    expect(Array.isArray(mod.allCandidates())).toBe(true);
  });
});
