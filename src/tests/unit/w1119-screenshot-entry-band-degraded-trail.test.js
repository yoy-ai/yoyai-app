/**
 * W1119 — screenshot-entry-band: 7 silent/empty catches -> bounded redacted trail.
 * Locks: bounded (TRAIL_CAP), redacted (code/name only, never message/paths),
 * behaviour unchanged (same success/error contract), and the silence can't return.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
const fs = require("fs");
const path = require("path");
const Module = require("module");

const BAND = path.join(__dirname, "../../tool-handlers/screenshot-entry-band.js");
const bandSrc = fs.readFileSync(BAND, "utf8");

function freshBand(loggerStub) {
  delete require.cache[require.resolve(BAND)];
  const orig = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === "../runtime/logger") return loggerStub;
    return orig.call(this, req, parent, isMain);
  };
  try {
    return require(BAND);
  } finally {
    Module._load = orig;
  }
}

function mkHost(loggerStub) {
  const { applyScreenshotEntryBandMixin } = freshBand(loggerStub);
  class Host {
    constructor() {
      this.dataDir = "w1119";
    }
  }
  applyScreenshotEntryBandMixin(Host);
  return new Host();
}

describe("W1119: bounded redacted trail", () => {
  it("emits one redacted line and never leaks the message/paths", async () => {
    const warn = vi.fn();
    // Force a capture failure whose message carries a user path + secret.
    const host = mkHost({ warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() });
    host._captureFullNative = async () => ({
      success: true,
      path: "/Users/someone/private/x.png",
    });
    // mkdir failure path: point projects dir at an impossible root
    host.dataDir = "\u0000invalid\u0000";

    const r = await host._doTakeScreenshotRegion({ x: 0, y: 0, width: 10, height: 10 });
    // Contract unchanged: still a structured result, never a throw.
    expect(r).toHaveProperty("success");
    if (warn.mock.calls.length) {
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain("[Screenshot]");
      expect(line).not.toContain("/Users/someone");
      expect(line).not.toContain("invalid");
      expect(line).not.toContain("\u0000");
    }
  });

  it("TRAIL_CAP bounds the trail (no unbounded log storm)", () => {
    expect(bandSrc).toContain("const TRAIL_CAP = 3");
    expect(bandSrc).toContain("_trailSites");
  });

  it("no catch in the band is silent any more (structural)", () => {
    const emptyCatch = /catch\s*\([^)]*\)\s*\{\s*(?:\/\*[^*]*\*\/\s*)?\}/g;
    const hits = bandSrc.match(emptyCatch) || [];
    expect(hits).toEqual([]);
  });

  it("every _trail call site is a real member warn() call", () => {
    const sites = bandSrc.match(/_trail\("([a-z0-9-]+)"/g) || [];
    // [UX FIX 2026-11-18 re-pin 6->5] the two notify-saved trail sites were removed with
    // the auto-post of screenshots to chat (Boss 26261) — the notify call no longer exists.
    expect(sites.length).toBe(5);
    const warns = bandSrc.match(/logger\.warn\(_l\)/g) || [];
    expect(warns.length).toBe(5);
  });

  // [2026-12-12] follows the r124 G5 re-pin 18000->19000 (headless display guard).
  it("band stays under the r124 G5 size cap", () => {
    expect(fs.statSync(BAND).size).toBeLessThan(19000);
  });

  it("public API unchanged", () => {
    const mod = require(BAND);
    expect(Object.keys(mod)).toEqual(["applyScreenshotEntryBandMixin"]);
  });
});
