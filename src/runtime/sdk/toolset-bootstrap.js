// ── Toolset Bootstrap + Dynamic Injection Registry ──────────────────────
// [AME Cycle 298] Extracted VERBATIM from agent.js §4 SPECIALIST ORCHESTRA
// (toolsForTier build + AME C296 tool-result offload wrap + setDynamicInjectCallback
// with 7 inject arms: browser / desktop / user-browser / app / email / calendar / coding).
//
// Design (Boss directive): Main agent is LIGHTWEIGHT.
// Specialist orchestra REMOVED (Boss directive May 2026)
// Intent classifier disabled — every message goes straight to main LLM.
// Research, planning, code review, devil's advocate are now direct tools.
"use strict";

const {
  toolsForTier,
  setDynamicInjectCallback,
  BROWSER_AGENT_TOOLS,
  DESKTOP_AGENT_TOOLS,
  EMAIL_AGENT_TOOLS,
  CALENDAR_AGENT_TOOLS,
  CODING_ASSISTANT_TOOLS,
  META_AGENT_TOOLS,
} = require("./tools");
const { makeInjectDesktopCrossover } = require("./desktop-crossover");
const { makeInjectAppControl } = require("./app-control-inject");
const { makeInjectBrowser } = require("./browser-inject");
const { makeInjectUserBrowser } = require("./user-browser-inject");
const { makeInjectDesktop } = require("./desktop-inject");
const { makeInjectEmail, makeInjectCalendar } = require("./personal-assistant-inject");
const { makeInjectCoding } = require("./coding-inject");
const { makeInjectMeta } = require("./meta-inject");
const { applyToolResultOffloadWrap } = require("./tool-result-offload-wrap");
// [P3-180 2026-11-01] Every tool call carries its OWN run's abortSignal.
const { bindRunSignalTools } = require("./run-signal");
// [2026-12-24 HEADLESS LANE] headless workers get the Playwright lane only.
const {
  isHeadless: isHeadlessInstance,
  applyHeadlessLaneGate,
  armBlockedForHeadless,
} = require("./headless-lane-gate");

// [win-sync w1137h] tool name -> the arm name the dynamic-inject callback understands, plus the newest
// bootstrap's live state. A tool that lives in an unarmed lazy group is still a real tool: the provider answers
// "unavailable tool", and a model told only that will improvise (curl, another app) or give up.
const _LAZY_ARM_FOR = new Map();
const _LAZY_LIVE = { tools: null, inject: null, logger: null };

// arm names match the strings the dynamic-inject callback switches on
_LAZY_ARM_FOR.set("automate_desktop", "automate_desktop");
_LAZY_ARM_FOR.set("desktop", "automate_desktop");
_LAZY_ARM_FOR.set("automate_browser", "automate_browser");
_LAZY_ARM_FOR.set("browser", "automate_browser");
_LAZY_ARM_FOR.set("user_browser", "user_browser");
for (const n of Object.keys(DESKTOP_AGENT_TOOLS || {})) _LAZY_ARM_FOR.set(n, "automate_desktop");
for (const n of Object.keys(BROWSER_AGENT_TOOLS || {})) _LAZY_ARM_FOR.set(n, "automate_browser");
for (const n of Object.keys(EMAIL_AGENT_TOOLS || {})) _LAZY_ARM_FOR.set(n, "email");
for (const n of Object.keys(CALENDAR_AGENT_TOOLS || {})) _LAZY_ARM_FOR.set(n, "calendar");
for (const n of Object.keys(CODING_ASSISTANT_TOOLS || {})) _LAZY_ARM_FOR.set(n, "coding");

/**
 * Called from the stream loop when the provider rejected a tool as unavailable. Arms the owning lazy group and
 * returns the names it added, so the model can retry in the same turn. Never throws: a miss is a no-op.
 * @param {string} toolName
 * @param {string|Error} errorText
 * @returns {string[]|null}
 */
function maybeAutoInjectForUnavailableTool(toolName, errorText) {
  try {
    const msg = String((errorText && (errorText.message || errorText)) || "");
    if (!/unavailable tool/i.test(msg)) return null;
    const name = String(toolName || "").trim();
    if (!name) return null;
    const arm = _LAZY_ARM_FOR.get(name);
    if (!arm) return null;
    if (typeof _LAZY_LIVE.inject !== "function" || !_LAZY_LIVE.tools) return null;
    const before = new Set(Object.keys(_LAZY_LIVE.tools));
    _LAZY_LIVE.inject(arm);
    const added = Object.keys(_LAZY_LIVE.tools).filter((k) => !before.has(k));
    if (added.length) {
      const _log = _LAZY_LIVE.logger || console;
      _log.info(
        `[SDK:Agent] [w1137h] auto-armed "${arm}" for unavailable tool "${name}" — ${added.length} tools added, model can retry`,
      );
      return added;
    }
    return null;
  } catch (e) {
    const _log = _LAZY_LIVE.logger || console;
    _log.debug("[SDK:Agent] [w1137h] auto-arm skipped: " + String((e && e.message) || e).slice(0, 140));
    return null;
  }
}

function bootstrapToolset({ tier, security, skills, apiKeys, devMode, text, logger, visionCapable }) {
  let tools;

  try {
    tools = toolsForTier(tier, { ...security, skills, apiKeys }, devMode, text);
    logger.debug("[SDK:Agent] 🔧 Full toolset: " + Object.keys(tools).length + " tools (no specialist routing)");
  } catch (e) {
    logger.debug("[SDK:Agent] ⏭️ Tool selection fallback: " + e.message);
    tools = toolsForTier(tier, { ...security, skills, apiKeys }, devMode, text);
  }

  // ── [2026-12-24 HEADLESS LANE] Strip every desk/OS lane for a headless worker.
  // Safari/Firefox AppleScript, user-browser CDP, desktop automation (mouse/keyboard/
  // AX/clipboard/screens), app-control and app_health heal (`open -a`) do not exist for
  // an instance with no screen and no user; automate_browser + web_* stay.
  if (isHeadlessInstance()) {
    tools = applyHeadlessLaneGate(tools);
    logger.debug("[SDK:Agent] headless lane gate: desk/OS tools removed, Playwright lane only");
  }

  // ── Tool Result Offloader — extracted to tool-result-offload-wrap.js [AME C296] ──
  tools = applyToolResultOffloadWrap({ tools, logger });

  // [win-sync w1140] Compact profile for small local models — DEFAULT OFF. A 3B given ~79 schemas narrates a
  // hallucinated tool failure instead of emitting the call; with 12 it emits cleanly. Opt in per lane with
  // security.toolProfile="compact" or YOY_TOOL_PROFILE=compact. Pure filter — it can never re-add a tool.
  const _toolProfile = String((security && security.toolProfile) || process.env.YOY_TOOL_PROFILE || "").trim();
  if (_toolProfile === "compact") {
    tools = require("./compact-tool-profile").applyCompactToolProfile(tools, logger);
  }

  // ── [P3-180 2026-11-01] Per-run abort signal binding ────────────────────
  // Outermost wrap on purpose: the call's own `abortSignal` (AI SDK v6 passes
  // one to every execute) is in scope for the tool body AND everything it calls
  // (block_run sub-steps, handlers, the master abort gate), so a tool can no
  // longer be blocked by the abort of a run it does not belong to.
  // Tools injected later on (browser/desktop/email/calendar/coding arms below)
  // are bound at their own assignment sites.
  tools = bindRunSignalTools(tools);

  // ── [win-sync w1130d] image-in-tool_result ───────────────────────────────
  // A screenshot result reaches the MODEL as [text + real image] (downscaled) when the run's model can see.
  // Presentation only: execution and the stored result are untouched. Fail-closed (null → SDK default JSON text)
  // and env-killable (YOY_VISION_TOOL_RESULT=0). Pure no-op for text-only models.
  const { applyVisionToolOutput, VISION_TOOL_NAMES } = require("./tool-result-vision");
  tools = applyVisionToolOutput({ tools, visionCapable: visionCapable === true });

  // ── Dynamic Tool Injection (Boss directive May 2026) ────────────────
  // When LLM calls automate_browser, automate_desktop, control_user_browser,
  // or control_any_app, inject that group's tools into the LIVE session.
  // Same API call, same conversation, zero latency penalty.
  // [win-sync w1137h] named, not anonymous: the exact same arm mechanism is replayed when the provider
  // rejects a tool as unavailable (see maybeAutoInjectForUnavailableTool).
  const injectForLazyArm = (toolName) => {
    const injected = [];

    // [2026-12-24 HEADLESS LANE] A headless worker never arms the desk/user-browser/app groups.
    if (isHeadlessInstance() && armBlockedForHeadless(toolName)) {
      logger.debug(`[SDK:Agent] headless lane gate: arm "${toolName}" blocked (Playwright lane only)`);
      return injected;
    }

    // [AME Cycle 237] Cross-Activation Helper extracted VERBATIM to ./desktop-crossover.js
    // (DESKTOP_CROSS_OVERLAP list + makeInjectDesktopCrossover factory). Call sites below unchanged.
    const injectDesktopCrossover = isHeadlessInstance()
      ? () => {} // [2026-12-24 HEADLESS LANE] no desktop crossover for a headless worker
      : makeInjectDesktopCrossover(tools, injected, DESKTOP_AGENT_TOOLS);

    // [AME Cycle 241] Browser arm extracted VERBATIM to ./browser-inject.js
    // (BROWSER_AGENT_TOOLS loop + injectDesktopCrossover cross-activation + debug log).
    if (toolName === "browser" || toolName === "automate_browser")
      makeInjectBrowser(tools, injected, BROWSER_AGENT_TOOLS, injectDesktopCrossover)();
    // [AME Cycle 243] Desktop arm extracted VERBATIM to ./desktop-inject.js
    // (DESKTOP_AGENT_TOOLS loop + debug log).
    if (toolName === "automate_desktop" || toolName === "desktop" || toolName === "desktop_perception")
      makeInjectDesktop(tools, injected, DESKTOP_AGENT_TOOLS)();
    // [AME Cycle 242] User-browser arm extracted VERBATIM to ./user-browser-inject.js
    // (BROWSER_AGENT_TOOLS loop + desktop-crossover cross-activation + debug log).
    if (toolName === "user_browser")
      makeInjectUserBrowser(tools, injected, BROWSER_AGENT_TOOLS, injectDesktopCrossover)();
    // [AME Cycle 239] App-control arm extracted VERBATIM to ./app-control-inject.js
    // (_openAIToYAR OpenAI→YAR converter + dynamicRegistry use_app scan + try/catch guard).
    if (toolName === "app") makeInjectAppControl(tools, injected)();
    // [AME Cycle 297] Email arm extracted VERBATIM to ./personal-assistant-inject.js
    if (toolName === "email") makeInjectEmail(tools, injected, EMAIL_AGENT_TOOLS)();
    // [AME Cycle 297] Calendar arm extracted VERBATIM to ./personal-assistant-inject.js
    if (toolName === "calendar") makeInjectCalendar(tools, injected, CALENDAR_AGENT_TOOLS)();
    // [AME Cycle 244] Coding arm extracted VERBATIM to ./coding-inject.js
    // (CODING_ASSISTANT_TOOLS loop + 🔧 debug log).
    if (toolName === "coding" || toolName === "coding_assistant")
      makeInjectCoding(tools, injected, CODING_ASSISTANT_TOOLS)();
    // [deep-audit w56] Meta group: self-reflection on demand (challenge_decision / search_failures /
    // list_action_recipes). Without this arm the meta tool would report success and inject nothing.
    if (toolName === "meta" || toolName === "meta_assistant") makeInjectMeta(tools, injected, META_AGENT_TOOLS)();
    // [win-sync w1130d] injected screenshot tools get the same model-facing image part — the arms assign raw
    // defs, so the vision wrap has to follow EVERY injection, not just the initial build.
    for (const name of injected) {
      if (!VISION_TOOL_NAMES.includes(name)) continue;
      const wrapped = applyVisionToolOutput({ tools: { [name]: tools[name] }, visionCapable: visionCapable === true });
      if (wrapped[name]) tools[name] = wrapped[name];
    }
    return injected;
  };

  setDynamicInjectCallback(injectForLazyArm);
  _LAZY_LIVE.tools = tools;
  _LAZY_LIVE.inject = injectForLazyArm;
  _LAZY_LIVE.logger = logger;

  return tools;
}

module.exports = { bootstrapToolset, maybeAutoInjectForUnavailableTool };
