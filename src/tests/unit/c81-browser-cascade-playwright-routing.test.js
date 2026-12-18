/**
 * [AME C81] browser-cascade.js Playwright-tier routing guards.
 *
 * Bug fixed: _callPlaywright called 8 methods that web-browser.js has NEVER
 * exported (facade exports { runTool, setBrowserAgentCallbacks } only) -
 * latent TypeError on every cascade fallback to the Playwright tier, masked
 * by CDP-first priority.
 *
 * Text-contract style (w34/w35 house pattern): no runtime require of
 * web-browser.js (module load starts a 10-min reaper interval -> vitest hang).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require2 = createRequire(import.meta.url);

const cascadeSrc = readFileSync(require2.resolve("../../tools/browser-cascade.js"), "utf8");
const readonlySrc = readFileSync(require2.resolve("../../tools/web-browser-readonly.js"), "utf8");
const facadeSrc = readFileSync(require2.resolve("../../tools/web-browser.js"), "utf8");

describe("C81 browser-cascade Playwright-tier routing", () => {
  it("G1: Playwright tier routes through runTool dispatcher, never phantom direct method CALLS", () => {
    // Quote-agnostic (w34 lesson): do not pin on a single quote style.
    expect(cascadeSrc).toMatch(/const\s*\{\s*runTool\s*\}\s*=\s*require\(["']\.\/web-browser["']\)/);
    // The 8 former phantom calls must be gone. Call-form regex (with "(")
    // so comments describing the old bug cannot self-trip the guard
    // (C80 lesson: scanners must not eat their own comments).
    const phantomCalls = [
      "navigate",
      "getText",
      "getHTML",
      "screenshot",
      "click",
      "type",
      "executeJS",
      "getPageRepresentation",
    ];
    for (const m of phantomCalls) {
      const callRe = new RegExp(`webBrowser\\s*\\.\\s*${m}\\s*\\(`);
      expect(cascadeSrc, `phantom call webBrowser.${m}(...) must be gone`).not.toMatch(callRe);
    }
  });

  it("G2: every runTool key used by the Playwright tier exists in a real registry (cross-file contract)", () => {
    // Keys routed by the cascade ...
    const routed = [
      "web_navigate",
      "web_get_text",
      "web_get_html",
      "web_screenshot",
      "web_click",
      "web_type",
      "web_get_page_representation",
    ];
    for (const key of routed) {
      // ... must be routed in the cascade switch (quote-agnostic)
      const callRe = new RegExp(`runTool\\(\\s*["']${key}["']`);
      expect(cascadeSrc, `cascade must call runTool("${key}")`).toMatch(callRe);
      // ... and must exist as a real implementation in the readonly registry
      const defRe = new RegExp(`async\\s+${key}\\s*\\(`);
      expect(readonlySrc, `registry key ${key} must exist in web-browser-readonly.js`).toMatch(defRe);
    }
  });

  it("G3: executeJS degrades gracefully in the PLAYWRIGHT tier (not the CDP case with same label)", () => {
    // Anchor inside _callPlaywright: _callCDP has a same-named executeJS case
    // (guard false-positive caught on first run — anchor before asserting).
    const pw = cascadeSrc.match(/async\s+_callPlaywright[\s\S]*?\n  \}/);
    expect(pw, "_callPlaywright method must exist").toBeTruthy();
    // Must attempt the agent session page lazily ...
    expect(pw[0]).toMatch(/require\(["']\.\/web-browser-agent["']\)/);
    expect(pw[0]).toMatch(/getPage\s*\(\s*\)/);
    // ... return ok:false when no page is live (cascade then falls through to
    // the AppleScript tier which supports executeJS), instead of TypeError.
    expect(pw[0]).toMatch(/Playwright tier: no live agent page for executeJS/);
    // evaluate only runs after the null-page guard
    const guardIdx = pw[0].search(/if\s*\(\s*!page\s*\)/);
    const evalIdx = pw[0].search(/page\.evaluate/);
    expect(guardIdx).toBeGreaterThan(-1);
    expect(evalIdx).toBeGreaterThan(guardIdx);
  });

  it("G4: facade export surface unchanged (C80 contract) - only runTool + setBrowserAgentCallbacks", () => {
    expect(facadeSrc).toMatch(/module\.exports\s*=\s*\{\s*runTool\s*,\s*setBrowserAgentCallbacks\s*\}/);
  });
});
