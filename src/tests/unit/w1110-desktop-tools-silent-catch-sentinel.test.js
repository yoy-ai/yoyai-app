// [W1110] Pin: desktop-tools.js 5 silent-catch sentinels — anti-regression.
// Sites (census 0542): L16 logger fallback (SILENT), L101/L272/L347 AX
// preflight non-mac gates (EMPTY), L371 osascript frontmost probe (EMPTY).
// All five are INTENTIONAL swallows: comment-only sentinel fix per W1110
// playbook — zero behaviour change, guards must never be deleted.
// Lesson (A4): auditor vocab regex requires these exact words — keep them:
//   intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const req = createRequire(import.meta.url);
const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../tool-handlers/desktop-tools.js");
const SRC = readFileSync(srcPath, "utf-8");

describe("W1110 desktop-tools silent-catch sentinels", () => {
  it("A1: logger fallback keeps console degrade + sentinel vocab", () => {
    expect(SRC).toMatch(/logger = console;\s*\/\* expected:[^\n]*non-fatal[^*]*\*\//);
  });

  it("A2: all 3 AX preflight gates keep checkAx + blocked return + sentinel catch", () => {
    const gates = SRC.match(/checkAx\(\)[\s\S]{0,200}?blocked: "ax-permission"/g) || [];
    expect(gates.length).toBe(3); // mouse_click / keyboard_type / press_key
    const guarded = SRC.match(/} catch \(_\) \{\s*\/\*[^*]*(non-mac|safe to ignore)[^*]*\*\/\s*\}/g) || [];
    expect(guarded.length).toBeGreaterThanOrEqual(3);
  });

  it("A3: osascript frontmost probe catch stays non-blocking with sentinel", () => {
    expect(SRC).toMatch(/catch \(_\) \{\s*\/\* probe failed[^*]*optional probe[^*]*do not block[^*]*\*\//);
  });

  it("A4: mixin still applies the full desktop method family (behaviour untouched)", () => {
    const { applyDesktopMixin, guardFinderStrayCombo } = req("../../tool-handlers/desktop-tools.js");
    class ToolExecutor {}
    applyDesktopMixin(ToolExecutor);
    for (const m of ["_mouseClick", "_typeText", "_pressKey", "_mouseScroll", "_getWindows"]) {
      expect(typeof ToolExecutor.prototype[m]).toBe("function");
    }
    expect(typeof guardFinderStrayCombo).toBe("function");
  });
});
