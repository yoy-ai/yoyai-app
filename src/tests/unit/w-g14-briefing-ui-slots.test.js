/**
 * G14 (2026-12-23) — Afternoon + Evening briefing controls exist in the AI Assistant tab.
 *
 * Before: proactive-tab.js only wired `proactive.morningBriefing`; the engine
 * (routine-agent/morning-briefing.js) reads three slots, so afternoon/evening could
 * never be enabled from the UI.
 *
 * This lock asserts the renderer now (a) knows both extra config keys and
 * (b) exposes the extra-slot handlers on window.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const RJS = path.resolve(__dirname, "../../renderer/js");
const src = readFileSync(path.join(RJS, "proactive-tab.js"), "utf8");

describe("G14 — afternoon/evening briefing controls in proactive-tab.js", () => {
  test("declares the two extra slots with the engine's cfg keys", () => {
    expect(src).toMatch(/afternoonBriefing/);
    expect(src).toMatch(/eveningBriefing/);
  });

  test("defaults match the engine: 13:00 afternoon, 18:30 evening", () => {
    expect(src).toMatch(/hour:\s*13,\s*minute:\s*0/);
    expect(src).toMatch(/hour:\s*18,\s*minute:\s*30/);
  });

  test("rows are injected at runtime (index.html untouched)", () => {
    expect(src).toMatch(/function ensureBriefingExtraControls/);
    expect(src).toMatch(/getElementById\("morning-briefing-card"\)/);
  });

  test("loadMorningBriefingControls also loads the extra slots", () => {
    expect(src).toMatch(/await loadBriefingExtraControls\(\)/);
  });

  test("handlers are exported on window", () => {
    for (const fn of ["loadBriefingExtraControls", "onBriefingSlotToggle", "onBriefingSlotTime"]) {
      expect(src).toMatch(new RegExp(`window\\.${fn}\\s*=`));
    }
  });

  test("saves go through saveProactiveSettings with the per-slot key", () => {
    expect(src).toMatch(/saveProactiveSettings/);
    expect(src).toMatch(/payload\[cfgKey\]/);
  });
});
