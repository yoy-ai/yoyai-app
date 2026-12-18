/**
 * skills-tab-capabilities-never-render.test.js — defect #345 (P1, launch-backlog)
 *
 * "CAPABILITIES TAB SHOWS 'Loading...' FOREVER — INSTALLED SKILLS ARE INVISIBLE
 *  AND UNMANAGEABLE"
 *
 * WHAT A REAL USER HIT (dom evidence, ~/YOY/ops/evidence/skills-run-2010.txt,
 * bed inst-a2-sk3 @9391, build be141773c, 2026-11-22 20:0x):
 *   preRegisterRows   : ["Loading..."]
 *   postRegisterRows  : [{ txt: "Loading...", hasRemove: false }]
 *   after-reload-open : { text: "Loading...", stuckLoading: true }
 *   stuck-after-12s   : { text: "Loading...", stuckLoading: true }
 *   console errors    : 0
 * ...while the IPC underneath was healthy (pluginGetAll returned the registered
 * skill, pluginContextStats 301/15000) and calling unifiedRenderList() by hand
 * rendered the row correctly. So this was never a data or IPC failure — the tab
 * simply never asked for a render.
 *
 * ROOT CAUSE (source, this test's contract):
 *   showTab("skills") in src/renderer/js/ui-utilities.js runs
 *   loadEnhancementStatuses() + loadSkillsAutoChains() + maybeAutoScanLocalTools()
 *   and nothing else. unifiedRenderList() — the ONLY function that replaces the
 *   static "Loading..." placeholder inside #unified-addon-list — is called from
 *   loadMcpTab() (src/renderer/js/skills-mcp.js), and loadMcpTab has ZERO callers
 *   in src/. A missing call, not a swallowed error: that is why the console was
 *   clean while the panel stayed blank.
 *
 * WHAT THIS FILE PINS (behavioural, not a grep):
 *   It lifts the SHIPPED showTab() out of ui-utilities.js and RUNS it against a
 *   stub document + a stub window, so every expectation is "which shipped call
 *   actually fired", not "does this string appear in the file".
 *
 *   1. showTab("skills") MUST reach a capabilities renderer (loadMcpTab or
 *      unifiedRenderList).                                   ← RED on f4d906288
 *   2. Opening a DIFFERENT tab must NOT drag the skills render in with it
 *      (the fix must be scoped to the skills branch, not bolted onto every tab).
 *   3. The placeholder the user is left staring at is the shipped one — i.e.
 *      "never rendered" and "still loading" are literally the same pixels.
 *   4. loadMcpTab() is still the single owner that calls unifiedRenderList(),
 *      so the fix routes through the owner instead of inventing a second render
 *      entry point.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const UI_UTILITIES = path.join(ROOT, "src/renderer/js/ui-utilities.js");
const SKILLS_MCP = path.join(ROOT, "src/renderer/js/skills-mcp.js");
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
    loadMcpTab: () => calls.push("loadMcpTab"),
    unifiedRenderList: () => calls.push("unifiedRenderList"),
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
    maybeAutoScanLocalTools: () => calls.push("maybeAutoScanLocalTools"),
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

function reachedCapabilitiesRenderer(calls) {
  return calls.includes("loadMcpTab") || calls.includes("unifiedRenderList");
}

describe("Capabilities tab renders installed skills (#345)", () => {
  it("1. showTab('skills') reaches the capabilities renderer", () => {
    const calls = runShowTab("skills");
    expect(
      reachedCapabilitiesRenderer(calls),
      "Opening Settings -> Skills never reached loadMcpTab() or unifiedRenderList(). " +
        "Calls that actually fired: [" +
        calls.join(", ") +
        "]. unifiedRenderList() is the only function that replaces the static " +
        '"Loading..." placeholder in #unified-addon-list, so the panel stays blank ' +
        "while the IPC underneath is healthy — the exact shape of the 2026-11-22 " +
        "user report (preRegisterRows/postRegisterRows both 'Loading...').",
    ).toBe(true);
  });

  it("2. the skills render is scoped to the skills tab, not every tab", () => {
    const memoryCalls = runShowTab("memory");
    expect(
      reachedCapabilitiesRenderer(memoryCalls),
      "Opening the Memory tab pulled in the skills renderer. The fix belongs in " +
        "the tab === 'skills' branch only — paying the edition-slot probe on every " +
        "tab switch is its own regression.",
    ).toBe(false);
  });

  it("3. the placeholder a user is stuck on is shipped, so blank == 'loading'", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf8");
    const at = html.indexOf('id="unified-addon-list"');
    expect(at, "#unified-addon-list must exist in index.html").toBeGreaterThan(-1);
    const block = html.slice(at, at + 400);
    expect(
      /Loading/.test(block),
      "#unified-addon-list no longer ships a static Loading placeholder — re-anchor " +
        "this defect's user-visible claim before closing it: " + block,
    ).toBe(true);
  });

  it("4. loadMcpTab() stays the single owner that calls unifiedRenderList()", () => {
    const src = fs.readFileSync(SKILLS_MCP, "utf8");
    const body = extractFunction(src, "async function loadMcpTab() {");
    expect(
      /unifiedRenderList\s*\(/.test(body),
      "loadMcpTab() is expected to be the one place that requests the capabilities " +
        "render; the fix must route through it rather than adding a second entry point. " +
        "Body: " + body,
    ).toBe(true);
  });
});
