/**
 * p28-u003: locks for renderer-accessibility flag + UIA snapshot diagnostics.
 * House pattern: pure CJS, vitest globals, source guards for launch args
 * (spawning real browsers in unit tests is not allowed).
 */
import { describe, it, expect } from "vitest"; // p28 house style: ESM vitest import (require("vitest") is not supported)
const fs = require("fs");
const path = require("path");

const BRIDGE_PATH = path.join(__dirname, "..", "..", "..", "src", "tools", "a11y-bridge-windows.js");
const CDP_PATH = path.join(__dirname, "..", "..", "..", "src", "tools", "cdp-launch.js");

function loadBridge() {
  // eslint-disable-next-line global-require
  const mod = require(BRIDGE_PATH);
  const Cls = mod && mod.prototype && mod.prototype.snapshot ? mod : mod.default || mod.WindowsA11yBridge || mod;
  return Cls;
}

describe("p28-u003 renderer accessibility", () => {
  it("G1 empty tree + browser context -> browserRendererBlind with actionable hint", () => {
    const Cls = loadBridge();
    const b = new Cls();
    const d = b._diagnoseTree([], { app: "Google Chrome" });
    expect(d.nodeCount).toBe(0);
    expect(d.effectivelyEmpty).toBe(true);
    expect(d.browserRendererBlind).toBe(true);
    expect(d.hint).toMatch(/force-renderer-accessibility|CDP/i);
  });

  it("G2 empty tree, no browser signal -> generic hint, blind=false", () => {
    const Cls = loadBridge();
    const b = new Cls();
    const d = b._diagnoseTree(null, { app: "Notepad" });
    expect(d.effectivelyEmpty).toBe(true);
    expect(d.browserRendererBlind).toBe(false);
    expect(typeof d.hint).toBe("string");
  });

  it("G3 non-empty tree -> clean diagnostics, no hint", () => {
    const Cls = loadBridge();
    const b = new Cls();
    const tree = [
      { className: "Button", label: "OK" },
      { className: "Edit", label: "Name" },
    ];
    const d = b._diagnoseTree(tree, {});
    expect(d.nodeCount).toBe(2);
    expect(d.effectivelyEmpty).toBe(false);
    expect(d.browserRendererBlind).toBe(false);
    expect(d.hint).toBeNull();
  });

  it("G4 browser frame in tree but empty renderer -> detected from tree classes", () => {
    const Cls = loadBridge();
    const b = new Cls();
    const d = b._diagnoseTree([{ className: "Chrome_WidgetWin_1", label: "" }], {});
    expect(d.browserRendererBlind).toBe(true);
  });

  it("S1 cdp-launch pushes --force-renderer-accessibility (guarded by opt-out env)", () => {
    const src = fs.readFileSync(CDP_PATH, "utf8");
    expect(src).toContain("--force-renderer-accessibility");
    expect(src).toContain("YOY_NO_RENDERER_A11Y");
  });

  it("S2 bridge exposes lastSnapshotDiagnostics surface", () => {
    const src = fs.readFileSync(BRIDGE_PATH, "utf8");
    expect(src).toContain("lastSnapshotDiagnostics");
    expect(src).toContain("_diagnoseTree");
  });
});
