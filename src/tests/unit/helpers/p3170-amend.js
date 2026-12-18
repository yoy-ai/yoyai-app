/**
 * p3170-amend.js — [P3-170 2026-11-01] Chat message ordering amendment.
 *
 * Contract (same as bridgeNormalize / normalize07c3 / w281Normalize):
 *   Reverse-map POST-PIN legitimate changes back to pin-era text before the
 *   byte-compare. Content-anchored exact-string replaces only — zero line
 *   splices, zero regex on structure. If the P3-170 content is absent the
 *   replaces are no-ops and the pin fails loudly (anti-neutering).
 *
 * What changed (P3-170, Boss report 2026-11-01 22:43):
 *   1. Live bubble creators now append through window._yoyChatTarget() so the
 *      thinking/stream/autoloop bubbles land in the SAME container as
 *      addMessage() during boot history staging (ordering bug: AI reply could
 *      render ABOVE the user's message).
 *   2. The boot staging swap now records _preStageCount and merges through
 *      window._yoyMergeStagedIntoReal(), relocating any bypass appendices BELOW
 *      the restored history.
 *
 * This module ONLY rewrites the pin-era comparison surface. Runtime behaviour
 * is untouched, and every guard still fails if the pins drift in any other way.
 */

const TARGET_LINE =
  'const messages = window._yoyChatTarget ? window._yoyChatTarget() : document.getElementById("messages");';
const TARGET_LINE_INDENTED = "    " + TARGET_LINE;
const TARGET_LINE_DEEP = "      " + TARGET_LINE;
const PIN_LINE = 'const messages = document.getElementById("messages");';

// ── index-inline-1.js (head) ────────────────────────────────────────────────

// [2026-11-02 quiet mode] Boss directive: internal-ops toasts and tool-name
// narration are machine noise. Three content-anchored amends inside
// index-inline-1.js; each one reverse-maps to the pin-era text so R23/R96/R97/
// R99 keep grading real drift elsewhere. If any anchor disappears the replace is
// a no-op and the byte-compare fails loudly (anti-neutering, same contract as
// bridgeNormalize / normalize07c3 / w281Normalize).
const QUIET_SMART_MERGE_LIVE =
  "    window.YOY.onSmartMergeNotify((data) => {\n" +
  "      // Boss directive 2026-11-02: cross-channel merge bookkeeping is machine\n" +
  "      // noise — log it, never paint it into the conversation.\n" +
  '      log("SmartMerge notify: " + (data && data.message ? data.message : "(no message)"));\n' +
  '      if (typeof window._internalToastsEnabled === "function" && !window._internalToastsEnabled()) return;\n' +
  '      const messages = document.getElementById("messages");';
const QUIET_SMART_MERGE_PIN =
  "    window.YOY.onSmartMergeNotify((data) => {\n" + '      const messages = document.getElementById("messages");';

const QUIET_TOOL_RUNNING_LIVE =
  "    window.YOY.onToolRunning((data) => {\n" +
  "      // Boss directive 2026-11-02: users do not need the machine's tool names\n" +
  '      // narrated at them. Quiet mode keeps the "working" signal, drops the jargon.\n' +
  "      const _quiet =\n" +
  '        typeof window._internalToastsEnabled === "function" ? !window._internalToastsEnabled() : true;\n' +
  '      const indicator = document.getElementById("typing-indicator");';
const QUIET_TOOL_RUNNING_PIN =
  "    window.YOY.onToolRunning((data) => {\n" + '      const indicator = document.getElementById("typing-indicator");';

function reverseMapHead(src) {
  return (
    src
      // [2026-11-02a] quiet gate around the smart-merge banner
      .replace(QUIET_SMART_MERGE_LIVE, QUIET_SMART_MERGE_PIN)
      // [2026-11-02b] quiet flag at the top of the tool-running handler
      .replace(QUIET_TOOL_RUNNING_LIVE, QUIET_TOOL_RUNNING_PIN)
      // [2026-11-02c] stream-footer label: quiet mode says "working"
      .replace(
        '          const tIcon = _quiet ? "⚙️" : TOOL_ICONS[data.tool] || "⚙️";\n' +
          '          const tLabel = _quiet ? "working" : data.tool.replace(/_/g, " ");\n',
        '          const tIcon = TOOL_ICONS[data.tool] || "⚙️";\n' +
          '          const tLabel = data.tool.replace(/_/g, " ");\n',
      )
      // [2026-11-02d] typing-bubble label: same
      .replace(
        '      const icon = _quiet ? "⚙️" : TOOL_ICONS[data.tool] || TOOL_ICONS.default;\n' +
          '      const toolLabel = _quiet ? "working" : data.tool.replace(/_/g, " ");\n',
        "      const icon = TOOL_ICONS[data.tool] || TOOL_ICONS.default;\n" +
          '      const toolLabel = data.tool.replace(/_/g, " ");\n',
      )
      // [1] onStreamChunk: comment + staging-aware target
      .replace(
        "      // [P3-170] staging-aware append target — stream bubble must land in the\n" +
          "      // same container as the user message during boot history staging\n" +
          TARGET_LINE_DEEP +
          "\n",
        "      " + PIN_LINE + "\n",
      )
      // [2] staging start: record pre-stage child count
      .replace(
        "          // [P3-170] remember how many children the real container had when\n" +
          "          // staging began — anything appended DIRECTLY to it during staging\n" +
          '          // (a bypass path) is a "live arrival" that must stay BELOW history.\n' +
          "          let _preStageCount = 0;\n" +
          "          if (_realContainer) {\n" +
          "            _preStageCount = _realContainer.children.length;\n",
        "          if (_realContainer) {\n",
      )
      // [3] staging swap: merge through the ordering helper
      .replace(
        "            // [P3-170] single merge point with live-arrival relocation: history\n" +
          "            // lands first, any bubbles appended directly during staging move to\n" +
          "            // the bottom — the AI reply can never end up ABOVE the user message.\n" +
          "            if (window._yoyMergeStagedIntoReal) {\n" +
          "              window._yoyMergeStagedIntoReal(_realContainer, _stage, _preStageCount);\n" +
          "            } else {\n" +
          "              while (_stage.firstChild) _realContainer.appendChild(_stage.firstChild);\n" +
          "            }\n",
        "            while (_stage.firstChild) _realContainer.appendChild(_stage.firstChild);\n",
      )
  );
}

// ── index-inline-families.js (part) ────────────────────────────────────────
function reverseMapPart(src) {
  return src
    .replace(
      "    // [P3-170] staging-aware append target (same container as addMessage)\n" + TARGET_LINE_INDENTED + "\n",
      "    " + PIN_LINE + "\n",
    )
    .replace("    // [P3-170] staging-aware append target\n" + TARGET_LINE_INDENTED + "\n", "    " + PIN_LINE + "\n");
}

module.exports = { reverseMapHead, reverseMapPart };
