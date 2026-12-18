/**
 * capability-router-fallback.test.js — Regression for Roadmap W1 (2026-09-25)
 *
 * Guards the fix: capability routing + template registry MUST work with ZERO
 * external dependency on `~/.local/bin/cli-hub`. Before the fix, a machine
 * without cli-hub got an empty matrix → use_app { capability } silently no-op'd.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { FALLBACK_MATRICES, getFallbackMatrices } = require("../../app-control/capability-matrix-fallback.js");
const { routeCapability } = require("../../app-control/capability-router.js");

describe("capability-matrix-fallback", () => {
  it("exposes the 5 capability matrices in cli-hub shape", () => {
    expect(Array.isArray(FALLBACK_MATRICES)).toBe(true);
    expect(FALLBACK_MATRICES.length).toBe(5);
    for (const m of FALLBACK_MATRICES) {
      expect(m).toHaveProperty("name");
      expect(m).toHaveProperty("display_name");
      expect(Array.isArray(m.clis)).toBe(true);
      expect(Array.isArray(m.capabilities)).toBe(true);
      expect(m.capabilities.length).toBeGreaterThan(0);
      for (const c of m.capabilities) {
        expect(typeof c.id).toBe("string");
        expect(c.id).toContain(".");
      }
    }
  });

  it("getFallbackMatrices() returns a fresh deep copy (constant cannot be mutated)", () => {
    const a = getFallbackMatrices();
    a[0].name = "MUTATED";
    a[0].capabilities.push({ id: "x.y" });
    const b = getFallbackMatrices();
    expect(b[0].name).not.toBe("MUTATED");
    expect(FALLBACK_MATRICES[0].name).not.toBe("MUTATED");
    expect(b[0].capabilities.length).toBe(FALLBACK_MATRICES[0].capabilities.length);
  });
});

describe("routeCapability works WITHOUT cli-hub (fallback path)", () => {
  // On CI/this machine cli-hub is absent, so fetchMatrices() falls back.
  it('routes "video editing" to a video capability with a non-empty result', async () => {
    const results = await routeCapability("video editing", () => new Set());
    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBeGreaterThan(0);
    const ids = results.map((r) => r.capabilityId);
    expect(ids).toContain("composite.assemble");
  });

  it('routes "make a logo" to a vector capability', async () => {
    const results = await routeCapability("make a logo", () => new Set());
    const ids = results.map((r) => r.capabilityId);
    expect(ids).toContain("visual.edit.vector");
  });

  it("marks candidate CLIs as installed based on the provided installer set", async () => {
    // Discover a real candidate from the ACTIVE matrix (external cli-hub, if present, else the
    // bundled fallback), declare it installed, and assert it is flagged. Robust to matrix
    // changes — the previous hard-coded "ffmpeg" drifted out of composite.assemble's cli list.
    const probe = await routeCapability("video editing", () => new Set());
    const composite0 = probe.find((r) => r.capabilityId === "composite.assemble");
    expect(composite0).toBeTruthy();
    const someCli = composite0.candidates[0].cli;

    const results = await routeCapability("video editing", () => new Set([someCli]));
    const composite = results.find((r) => r.capabilityId === "composite.assemble");
    expect(composite).toBeTruthy();
    const marked = composite.candidates.find((c) => c.cli === someCli);
    expect(marked.installed).toBe(true);
  });

  it("returns [] for an empty query (no false routing)", async () => {
    const results = await routeCapability("", () => new Set());
    expect(results).toEqual([]);
  });
});
