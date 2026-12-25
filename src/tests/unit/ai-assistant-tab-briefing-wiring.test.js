// 2026-12-23 — regression for the AI Assistant tab briefing wiring.
//
// The Morning Briefing card lives in the AI Assistant tab (index.html
// #morning-briefing-card) and proactive-tab.js can inject Afternoon / Evening
// rows into it — but the loader (loadMorningBriefingControls) had NO caller in
// the renderer: its only caller was loadProactiveTab(), which itself is never
// called. Result: the card rendered with empty values and no afternoon/evening
// slots at all.
//
// This guard locks the wiring: loadAIAssistantTab() must invoke the briefing
// loader, and the loader chain (-> loadBriefingExtraControls) must stay intact.
const fs = require("fs");
const path = require("path");

const RENDERER = path.join(__dirname, "../../renderer/js");
const aiTab = fs.readFileSync(path.join(RENDERER, "ai-assistant-tab.js"), "utf8");
const proactiveTab = fs.readFileSync(path.join(RENDERER, "proactive-tab.js"), "utf8");

describe("AI Assistant tab — briefing controls wiring", () => {
  test("loadAIAssistantTab() calls the briefing loader", () => {
    const fnStart = aiTab.indexOf("async function loadAIAssistantTab()");
    expect(fnStart).toBeGreaterThan(-1);
    // Only look inside the function body (up to the next top-level function decl)
    const body = aiTab.slice(fnStart, fnStart + 4000);
    expect(body).toMatch(/loadMorningBriefingControls\s*\(/);
  });

  test("the briefing loader is exported on window (so the tab can reach it)", () => {
    expect(proactiveTab).toMatch(/window\.loadMorningBriefingControls\s*=\s*loadMorningBriefingControls/);
  });

  test("loadMorningBriefingControls() still injects the afternoon/evening rows", () => {
    expect(proactiveTab).toMatch(/await\s+loadBriefingExtraControls\(\)/);
    expect(proactiveTab).toMatch(/afternoonBriefing/);
    expect(proactiveTab).toMatch(/eveningBriefing/);
  });

  test("all three briefing slots are configurable (enable + time)", () => {
    expect(proactiveTab).toMatch(/morning-briefing-enabled/);
    expect(proactiveTab).toMatch(/data-briefing-slot/);
    expect(proactiveTab).toMatch(/onBriefingSlotToggle/);
    expect(proactiveTab).toMatch(/onBriefingSlotTime/);
  });
});
