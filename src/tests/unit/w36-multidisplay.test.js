import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(__dirname, "../../..");
const swift = readFileSync(resolve(root, "src/tools/a11y-helper/a11y-watch.swift"), "utf8");
const sense = readFileSync(resolve(root, "src/tools/desktop-sense.js"), "utf8");

describe("W36 multi-display sensing", () => {
  it("C1: swift daemon has displaysSnapshot()", () => {
    expect(swift).toContain("func displaysSnapshot()");
  });
  it("C2: sense_hello includes displays baseline", () => {
    expect(swift).toContain('"displays": displaysSnapshot()');
  });
  it("C3: window_display (cross-display move) event emitted", () => {
    expect(swift).toContain('emit("window_display"');
  });
  it("C4: display_change (connect/disconnect) via distributed notification", () => {
    expect(swift).toContain("NSApplicationDidChangeScreenParametersNotification");
    expect(swift).toContain('emit("display_change"');
  });
  it("C5: displayIndex maps frame midpoint to screen", () => {
    expect(swift).toContain("func displayIndex(forFrame");
    expect(swift).toContain("NSPointInRect");
  });
  it("C6: node sense ingests display_change", () => {
    expect(sense).toContain("case 'display_change':");
  });
  it("C7: node sense ingests window_display", () => {
    expect(sense).toContain("case 'window_display':");
  });
  it("C8: sense_hello stores displays into state", () => {
    expect(sense).toContain("if (evt.displays) this._state.displays = evt.displays");
  });
  it.skipIf(process.platform !== "darwin")("C9: daemon binary is fresh (contains displays)", () => {
    const { execFileSync } = require("node:child_process");
    const out = execFileSync("strings", ["src/tools/a11y-helper/a11y-watch"], {
      timeout: 120000,
      cwd: root,
    }).toString();
    const hits = out.split("\n").filter((l) => l.includes("displays")).length;
    expect(hits).toBeGreaterThan(0);
  });
});
