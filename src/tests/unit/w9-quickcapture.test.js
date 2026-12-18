import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src =
  readFileSync(resolve(process.cwd(), "src/tools/cdp-browser.js"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/tools/cdp-nav.js"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/tools/cdp-registry.js"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/tools/cdp-interact.js"), "utf8"); // [AME C52] head+nav concat
const navSrc = readFileSync(resolve(process.cwd(), "src/tools/cdp-registry.js"), "utf8"); // [AME C79] quickCapture moved to registry // [AME C52] nav-only read for first-occurrence regex tests

describe("W9 — quickCapture fast visual check", () => {
  it("quickCapture exists and is exported", () => {
    expect(src).toMatch(/async function quickCapture/);
    expect(src).toMatch(/module\.exports[\s\S]{0,200}quickCapture/);
  });
  it("captures at deviceScaleFactor 1 (not retina 2x)", () => {
    const m = navSrc.match(/quickCapture[\s\S]{0,800}/); // [AME C52] anchor in nav (first occurrence = original order)
    expect(m[0]).toContain("deviceScaleFactor: 1");
  });
  it("supports element-region clip via selector", () => {
    // [re-pin 2026-11-14] Was anchored to the FIRST raw "quickCapture" occurrence
    // (a banner comment) with a 1400-char window. Fn-head locals pushed the
    // `clip` param to offset 1414 from that banner — 14 chars outside the window,
    // so the assertion failed while the product behaviour was intact. Anchor to
    // the fn decl instead (same fix already applied to the jpeg test below) and
    // give the window headroom for future fn-head locals.
    const m = navSrc.match(/async function quickCapture[\s\S]{0,1800}/);
    expect(m[0]).toContain("clip");
    expect(m[0]).toContain("selector");
  });
  it("uses jpeg q60 (small payload for quick checks)", () => {
    // [AME C45 2026-10-18] window anchored to the fn decl (was first banner
    // occurrence) — accessor-seam locals at fn head pushed jpeg past 500 chars.
    const m = src.match(/async function quickCapture[\s\S]{0,500}/);
    expect(m[0]).toContain("jpeg");
    expect(m[0]).toContain("quality: 60");
  });
  it("resets device metrics override after capture (no lingering emulation)", () => {
    const m = src.match(/async function quickCapture[\s\S]{0,2600}/);
    expect(m[0]).toContain("clearDeviceMetricsOverride");
  });
  it("full-res screenshot() untouched as evidence path", () => {
    const m = src.match(/async function screenshot\(\)[\s\S]{0,700}/); // [C156] W105 null-data retry guard comment pushed format:"png" past 300 — fd068630-attributed window widen
    expect(m[0]).toContain('format: "png"');
  });
});
