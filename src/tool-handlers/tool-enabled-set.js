// tool-enabled-set.js — extracted verbatim from tool-executor.js [AME C484]
// Enabled-set computation: which advertised tools pass the security config
// (locked-mode always-safe set, security toggles, SpecialistRouter key
// detection for generate_image). Deps injected per call, never frozen
// snapshots (C224 live-getter idiom):
//   { loadConfig: () => config | null, getToolDefinitions: () => defs[] }
// [debt row 265] 187-line body split into module-level single-owner helpers
// (lists moved verbatim — the add() call shapes are audit-pinned by
// fleet-tool-gate / r78 re-pins). Behaviour byte-identical.
"use strict";

const { makeWarnOnce, emsg: _emsg } = require("../tools/warn-once-owner"); // bounded warn-once single owner
// Module-level so the trail is once-per-process, not once-per-call.
const _warnOnce = makeWarnOnce("tool-enabled-set");

// SINGLE OWNER: v1.5.86 core agent tools — ALWAYS available (no security
// risk). Base set, moved verbatim from the inline Set literal.
function _coreAlwaysSafeTools() {
  return new Set([
    "web_search",
    "get_weather",
    "get_news",
    "web_fetch",
    "manage_schedule",
    // Always-safe tools — available even in locked mode
    "list_directory",
    "file_save_smart",
    "file_find_smart",
    "read_file",
    "read_attachment",
    "save_file",
    "read_file_chunk",
    "duplicate_to_desktop",

    "memory_read",
    "memory_write",
    "recall_context",
    "situation_record", // [2026-12-22] write side of the user-situation ledger
    "request_secure_login", // [2026-12-23] secure input card — vault entry the agent never sees
    "request_secure_code", // [2026-12-24] OTP / 2FA code card — vault entry the agent never sees
    "request_secure_details", // [2026-12-24] secure details card — vault entry the agent never sees
    // [W4 2026-10-23] governance READ-ONLY consults — safe even locked:
    // arbitrate only reads tab state and returns a decision; identity
    // reads/asserts login memory. Neither drives the browser.
    "browser_tab_arbitrate",
    "browser_identity",
    "plan_project",
    "review_code",
    "search_code",
    "check_syntax",
    "edit_file",
    "run_tests",
    "git_status",
    "git_diff",
    "git_commit",
    "git_log",
    "analyze_project",
    "query_project",
    "impact_analysis",
    "module_map",
    "project_report",
    "challenge_decision",
    "research_topic",
    "yoy_health_check",
  ]);
}

// SINGLE OWNER: simple security toggles that map 1:1 to a tool add.
function _addToggledTools(sec, enabled) {
  if (sec.screenCapture) enabled.add("take_screenshot");
  if (sec.shell) enabled.add("shell_exec"); // shell_exec is the unified SDK tool name
}

// SINGLE OWNER: desktop input-control family (verbatim list), gated by
// inputControl OR desktopAutomation.
function _addInputControlTools(sec, enabled) {
  if (sec.inputControl || sec.desktopAutomation) {
    [
      "clipboard_read",
      "clipboard_write",
      "keyboard_type",
      "move_mouse",
      "mouse_click",
      "mouse_scroll",
      "press_key",
      "focus_window",
      "get_windows",
      "get_system_overview",
      "mouse_drag",
      "a11y_snapshot",
      "a11y_find",
      "a11y_click",
      "perceive",
      "desktop_agent",
    ].forEach((t) => {
      enabled.add(t);
    });
  }
}

// SINGLE OWNER: generate_image gating — explicit enhancements config first,
// else Wave-3 SpecialistRouter key detection over the saved api-key pool.
function _addImageGenTools(config, sec, enabled) {
  const enh = sec.enhancements || {};
  if (enh.imagegen?.enabled || enh.imagegen?.apiKey) {
    enabled.add("generate_image");
  } else {
    // Wave 3: Also enable generate_image when SpecialistRouter can resolve
    // (any saved key with image-gen capability) — same pattern as videogen
    try {
      var _imgSkillsCfg = config.skills || {};
      var _imgSkill = _imgSkillsCfg.imagegen || {};
      var _imgPoolKeys = (config.apiKeys || []).slice();
      if (_imgSkill.key && _imgSkill.provider && !_imgPoolKeys.some((k) => k && k.key === _imgSkill.key)) {
        _imgPoolKeys.push({ provider: _imgSkill.provider, key: _imgSkill.key });
      }
      var _imgSR = require("../ai/specialist-router");
      var _imgSRRes = _imgSR.resolve("image_generation", {
        currentProvider: config.provider || "",
        apiKeys: _imgPoolKeys,
      });
      if (_imgSRRes) enabled.add("generate_image");
    } catch (_imgE) {
      _warnOnce("imagegen-resolve", "specialist router resolve skipped: " + _emsg(_imgE));
    }
  }
}

// SINGLE OWNER: Playwright web browser tools (verbatim list), gated by
// browserControl (same as Security tab toggle).
function _addBrowserControlTools(sec, enabled) {
  if (sec.browserControl) {
    [
      "web_navigate",
      "web_screenshot",
      "web_get_text",
      "web_get_html",
      "web_click",
      "web_type",
      "web_search_google",
      "web_extract_links",
      "web_wait_for",
      "web_get_page_representation",
      "browser_trusted_input",
      "browser_render_control",
      "browser_bridge",
      // Browser Agent (privacy-safe headed automation)
      "web_agent_start",
      "web_agent_navigate",
      "web_agent_screenshot",
      "web_agent_click",
      "web_agent_autofill",
      "web_agent_type",
      "web_agent_confirm",
      "web_agent_status",
      "web_agent_stop",
      // Wave 3: CAPTCHA + Profile + Checkpoints
      "web_agent_check_captcha",
      "web_agent_downloads",
      "web_agent_extract",
      "web_agent_batch",
      "web_agent_fill_profile",
      "web_agent_checkpoint",
      "web_agent_resume",
      // Wave 4: Smart fill, select, scroll, price monitor
      "web_agent_smart_fill",
      "web_agent_select",
      "web_agent_scroll",
      "web_agent_price_monitor",
      // [W4/W5 2026-10-23] Real-browser control shares the browserControl gate.
      // browser_tab_arbitrate / browser_identity are base-set entries above
      // (read-only consults) — deliberately not re-added here.
      "safari_control",
      "firefox_control",
    ].forEach((t) => {
      enabled.add(t);
    });
  }
}

// SINGLE OWNER: extended creative/analysis tools — always safe (no security
// risk, local-only or API-based creative tools), available even in locked
// mode. Verbatim list.
// [Wave 5 Cleanup] speak/list_voices, listen_microphone, run_local_ai,
// list_local_models already removed upstream — do not re-add.
function _addExtendedTools(enabled) {
  [
    "create_document",
    "create_chart",
    "create_presentation",
    "create_spreadsheet",
    "create_qrcode",
    "read_qrcode",
    "todo_write", // [win-sync w1131a] task list (plan artifact)
    "todo_read",
    "create_diagram",
    "edit_image",
    "edit_media",
    "transcribe_audio",
    "watch_video",
    "watch_screen",
    "record_screen",
    "tts",
    "create_svg",
    "request_user_confirmation",
  ].forEach((t) => {
    enabled.add(t);
  });
}

// SINGLE OWNER: MCP plugin tools always pass through — the separate
// Security-tab lock was removed 2026-12-19 (Boss directive). Per-server on/off
// lives in Extensions; Safe Mode still blocks every MCP tool upstream.
function _addMcpPluginTools(_sec, enabled, getToolDefinitions) {
  for (const t of getToolDefinitions()) {
    if (t.function?.name?.startsWith("mcp_")) {
      enabled.add(t.function.name);
    }
  }
}

function getEnabledToolDefinitions({ loadConfig, getToolDefinitions } = {}) {
  if (!loadConfig) return [];
  const config = loadConfig();
  const sec = config.security || { lockedMode: true };

  const enabled = _coreAlwaysSafeTools();

  if (!sec.lockedMode) {
    _addToggledTools(sec, enabled);
    _addInputControlTools(sec, enabled);
    _addImageGenTools(config, sec, enabled);
    // Video/Music — always enabled. Backend auto-detects keys from saved API keys.
    // No security toggle needed — these are creative tools with no PC access.
    enabled.add("generate_video");
    enabled.add("edit_video");
    enabled.add("generate_music");
    _addBrowserControlTools(sec, enabled);
  }

  _addExtendedTools(enabled);
  _addMcpPluginTools(sec, enabled, getToolDefinitions);

  return getToolDefinitions().filter((t) => enabled.has(t.function?.name));
}

module.exports = { getEnabledToolDefinitions };
