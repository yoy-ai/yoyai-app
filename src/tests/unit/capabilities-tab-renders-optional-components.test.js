/**
 * capabilities-tab-renders-optional-components.test.js — Capabilities panel
 * "Loading components…" never clears
 *
 * WHAT A REAL USER SEES (dom evidence, real app on main 1c052bc4b, isolated bed
 * cdp 4397, 2026-12-10 13:46–13:48, launch-verify-bed/ev-a6-skills-run-06/-07):
 *   Capabilities panel #content-skills opened with the real #settings-quick-btn:
 *     Enhanced Functions cards : 8 rendered (4 core + 4 key), 0 console errors
 *     Optional Components list : <p>Loading components…</p>
 *         display=block, visible=true, rect 852x15
 *     after 6s + after installing a real skill : unchanged
 *
 * ROOT CAUSE (source, this test's contract):
 *   The Optional Components list (#components-list) lived in its own Settings
 *   tab until 4776cee68 (#4902, 2026-12-05, "fold Components into Capabilities"),
 *   which moved the markup into #content-skills and removed the tab button.
 *   showTab() still only reaches renderComponentsTab() when
 *   tab === "components" (src/renderer/js/ui-utilities.js), and index.html no
 *   longer has any button that passes "components". So the list moved house but
 *   nothing ever asks it to render — a missing call, not a swallowed error,
 *   which is why the console stays clean while the placeholder stays on screen.
 *
 * WHAT THIS FILE PINS (behavioural, not a grep):
 *   It lifts the SHIPPED showTab() out of ui-utilities.js and RUNS it against a
 *   stub document + a stub window, exactly like the sibling #345 guard
 *   (skills-tab-capabilities-never-render.test.js). Every expectation is "which
 *   shipped call actually fired".
 *
 *   1. showTab("skills") MUST reach renderComponentsTab, because that is the
 *      only tab the list can be opened from now.       ← RED on 1c052bc4b
 *   2. The existing route still works: showTab("components") reaches it too
 *      (nothing is taken away from callers that still pass that tab name).
 *   3. Opening a DIFFERENT tab must NOT render the components list
 *      (the fix is scoped to the skills branch, not bolted onto every tab).
 *   4. The list really is inside the Capabilities panel, and there really is no
 *      other tab button that could reach it — so if either fact ever changes,
 *      this test says so instead of silently pinning a stale layout.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const UI_UTILITIES = path.join(ROOT, "src/renderer/js/ui-utilities.js");
const INDEX_HTML = path.join(ROOT, "src/renderer/index.html");

/** Lift one function's source by brace-matching, so no part of it is retyped here. */
function extractFunction(src, header) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error("shipped source no longer contains: " + header);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced braces while lifting: " + header);
}

function stubElement() {
  return {
    classList: { add() {}, remove() {}, contains: () => false },
    style: {},
    scrollTop: 0,
    textContent: "",
    value: "",
  };
}

function stubDocument() {
  return {
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => stubElement(),
  };
}

/**
 * Run the SHIPPED showTab(tab) and report every shipped call that actually
 * fired. Unknown identifiers resolve to no-ops via the Proxy, so a future
 * addition to showTab cannot crash the harness — it just shows up in `calls`.
 */
function runShowTab(tab) {
  const src = fs.readFileSync(UI_UTILITIES, "utf8");
  const showTabSrc = extractFunction(src, "function showTab(tab) {");

  const calls = [];
  const windowStub = {
    renderComponentsTab: () => calls.push("renderComponentsTab"),
  };

  const scope = {
    document: stubDocument(),
    window: windowStub,
    // Mirrors the shipped _callIfReady (src/renderer/js/index-inline-call-helpers.js):
    // dispatch to window[name] when it exists, otherwise it would retry and give up.
    _callIfReady(name, ...args) {
      if (typeof windowStub[name] === "function") windowStub[name](...args);
      else calls.push("deferred:" + name);
    },
    loadEnhancementStatuses: () => calls.push("loadEnhancementStatuses"),
    loadSkillsAutoChains: () => calls.push("loadSkillsAutoChains"),
    loadAccountTab: () => calls.push("loadAccountTab"),
    loadChannelStatus: () => calls.push("loadChannelStatus"),
    loadMemoryStats: () => calls.push("loadMemoryStats"),
    loadAutoBackupSettings: () => calls.push("loadAutoBackupSettings"),
    loadKnowledgeViewer: () => calls.push("loadKnowledgeViewer"),
    checkLocalAIStatus: () => calls.push("checkLocalAIStatus"),
    initMLXSection: () => calls.push("initMLXSection"),
    loadTrialStatus: () => calls.push("loadTrialStatus"),
    updateRoutingDropdowns: () => calls.push("updateRoutingDropdowns"),
    loadExtensionsTab: () => calls.push("loadExtensionsTab"),
    loadAdvancedTab: () => calls.push("loadAdvancedTab"),
    loadAIAssistantTab: () => calls.push("loadAIAssistantTab"),
    _quietLoad: (fn) => calls.push("quietLoad"),
  };

  const scopeProxy = new Proxy(scope, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : () => {}),
  });

  // eslint-disable-next-line no-new-func -- deliberate: execute the shipped body, not a copy
  const factory = new Function("__scope", "with (__scope) { " + showTabSrc + "; return showTab; }");
  const showTab = factory(scopeProxy);
  showTab(tab);
  return calls;
}

/** Index of an HTML element's opening tag, by id, so the layout claims are read, not remembered. */
function indexOfElement(html, id) {
  return html.indexOf('id="' + id + '"');
}

/** True when <p>Loading components…</p> is shipped inside #components-list, i.e. blank == "loading". */
function placeholderIsShipped(html) {
  const open = indexOfElement(html, "components-list");
  if (open < 0) return false;
  const close = html.indexOf("</div>", open);
  return html.slice(open, close).includes("Loading components");
}

describe("Capabilities panel renders Optional Components", () => {
  it("1. showTab('skills') reaches renderComponentsTab", () => {
    const calls = runShowTab("skills");
    expect(
      calls.includes("renderComponentsTab"),
      "Opening Settings -> Capabilities never reached renderComponentsTab(). The " +
        "Optional Components list (#components-list) was moved into this panel by " +
        "4776cee68 (#4902) and has no tab button of its own any more, so nothing " +
        "replaces its shipped 'Loading components…' placeholder. Calls that " +
        "actually fired: [" +
        calls.join(", ") +
        "].",
    ).toBe(true);
  });

  it("2. the pre-existing showTab('components') route still reaches it", () => {
    const calls = runShowTab("components");
    expect(calls.includes("renderComponentsTab")).toBe(true);
  });

  it("3. the components render is scoped to the skills branch, not every tab", () => {
    const memoryCalls = runShowTab("memory");
    expect(
      memoryCalls.includes("renderComponentsTab"),
      "Opening the Memory tab pulled in the components renderer. The fix belongs " +
        "in the tab === 'skills' branch only — listing components on every tab " +
        "switch is its own regression.",
    ).toBe(false);
  });

  it("4. the layout facts this fix relies on are still true", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf8");
    const skillsAt = indexOfElement(html, "content-skills");
    const extensionsAt = indexOfElement(html, "content-extensions");
    const listAt = indexOfElement(html, "components-list");

    expect(skillsAt, "#content-skills must exist in index.html").toBeGreaterThan(-1);
    expect(listAt, "#components-list must exist in index.html").toBeGreaterThan(-1);
    expect(
      listAt > skillsAt && listAt < extensionsAt,
      "#components-list is no longer inside #content-skills. If the list moved to " +
        "its own tab again, the render call added for it should move with it.",
    ).toBe(true);

    const tabButtons = html.match(/class="tab"[^>]*>/g) || [];
    const componentsButton = tabButtons.some((tag) => tag.includes("showTab('components')"));
    expect(
      componentsButton,
      "A Settings tab button for 'components' exists again. Then test 1 is no " +
        "longer the only route and this file should be re-anchored.",
    ).toBe(false);

    expect(
      placeholderIsShipped(html),
      "#components-list should still ship its own 'Loading components…' " +
        "placeholder — that is what makes 'never rendered' and 'still loading' " +
        "the same pixels.",
    ).toBe(true);
  });
});
