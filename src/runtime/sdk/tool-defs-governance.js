"use strict";
/**
 * tool-defs-governance.js — Browser Governance pack (W4 2026-10-23)
 * ─────────────────────────────────────────────────────────────────────────────
 * Agent surface for the browser-control waves:
 *   W1 TabGovernor   — tab-creation arbitration (L0 identity → L1 origin →
 *                      L2 blank → L3 audited new)
 *   W2 IdentityCard  — per-origin account-level login memory
 *   W3 SafariActions — JXA action layer for the user's real Safari
 *
 * Kept OUT of tool-defs-browser.js on purpose: the browser pack is byte-pinned
 * by r21-tool-defs-pack-split lineage; governance is a NEW pack (same doctrine
 * as C76's declared post-zone additions — new capability = new pack, pin
 * untouched). Header deps follow the same allowed set (ai + tool-state).
 */
const { jsonSchema } = require("ai");
const { execTool } = require("./tool-state");

// ── TabGovernor consult ──────────────────────────────────────────────────────
const browserTabArbitrate = {
  description:
    "Before opening any browser tab, consult the tab governor: decides reuse-existing-tab (same origin/identity) vs reuse-blank vs create-new. Prevents tab spam and login-wall re-hits.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      url: { type: "string", description: "The URL you want to end up on" },
      account: { type: "string", description: "Optional: specific login identity wanted (e.g. email/handle)" },
      why: { type: "string", description: "One-line reason if you believe a NEW tab is required" },
    },
    required: ["url"],
  }),
  execute: async (args) => execTool("browser_tab_arbitrate", args),
};

// ── IdentityCard ─────────────────────────────────────────────────────────────
const browserIdentity = {
  description:
    "Login identity cards: who is logged in on an origin (account, confidence), all known accounts, or assert the current account. High-confidence = user-asserted or DOM marker.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["check", "list", "assert"],
        description: "check=read card for url; list=all cards for origin; assert=user states current account",
      },
      url: { type: "string", description: "Page URL (origin extracted from it)" },
      account: { type: "string", description: "For assert: the account now logged in" },
    },
    required: ["action", "url"],
  }),
  execute: async (args) => execTool("browser_identity", args),
};

// ── SafariActions ────────────────────────────────────────────────────────────
const safariControl = {
  description:
    "Drive the user's REAL Safari (never auto-launches it; returns safari-not-running if closed): navigate front tab, get url/title, opt-in JS eval (needs Safari's Allow-JavaScript-from-Apple-Events pref).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: { type: "string", enum: ["navigate", "get_state", "do_js", "activate"], description: "What to do" },
      url: { type: "string", description: "For navigate" },
      js: { type: "string", description: "For do_js (opt-in, may be denied by Safari prefs)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("safari_control", args),
};

// ── Firefox RemoteAgent (W5 2026-10-23) ──────────────────────────────────────
const firefoxControl = {
  description:
    "Drive the user's REAL Firefox via its RemoteAgent (never auto-launches; returns firefox-remote-not-running if the debug port is closed): navigate (reuses a same-origin tab first — tab discipline), list tabs, activate tab.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: { type: "string", enum: ["navigate", "get_state", "list_tabs", "activate"], description: "What to do" },
      url: { type: "string", description: "For navigate" },
      tabId: { type: "string", description: "For activate (from list_tabs)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("firefox_control", args),
};

// ── Trusted Input (WEAPONS-ARSENAL-v2 P0-W1, 2026-10-23) ─────────────────────
// Real isTrusted=true input via CDP Input domain. For hard targets that reject
// synthetic clicks: admin consoles, React SPAs, anti-bot pages, shadow DOM.
const browserTrustedInput = {
  description:
    "TRUSTED browser input (isTrusted=true) for HARD targets — pages that silently ignore normal web_click: admin consoles (Shopify/admin panels), React/Vue SPAs with isTrusted checks, shadow-DOM buttons, pickers that only open on real hover/press. " +
    "Selector resolution pierces open shadow roots automatically. Falls back gracefully — if it reports fallback:'dom', retry with web_click. " +
    "ESCALATION LADDER: web_click first → this tool when a click lands but nothing changes → API token route when the page is login-walled. Never retry the same failing method more than twice; escalate the WEAPON, not the effort. " +
    "Actions: click (selector), click_coords (raw viewport x/y — for popovers <10s lifecycle), type (CJK-safe insertText + React native-setter rescue), key_seq (Enter/Tab/Escape on focused element). " +
    "Pass verify:true to get a before/after state diff — a click with no observable change comes back with a warning (treat it as a MISS, not success).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: { type: "string", enum: ["click", "click_coords", "type", "key_seq"], description: "Input action" },
      selector: { type: "string", description: "CSS selector for click/type (shadow-piercing)" },
      x: { type: "number", description: "For click_coords: viewport X" },
      y: { type: "number", description: "For click_coords: viewport Y" },
      text: { type: "string", description: "For type: text to enter (CJK safe)" },
      keys: { type: "array", items: { type: "string" }, description: "For key_seq: e.g. ['Enter'] or ['Tab','Enter']" },
      double: { type: "boolean", description: "Double-click (click/click_coords)" },
      button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)" },
      append: { type: "boolean", description: "For type: append instead of replace" },
      settleMs: { type: "number", description: "Post-action settle wait ms (default 250)" },
      verify: {
        type: "boolean",
        description: "Snapshot page state before/after and report a diff (URL/text/DOM); no change = MISS warning",
      },
      verifySettleMs: { type: "number", description: "With verify: wait before the after-snapshot (default 500)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("browser_trusted_input", args),
};

// ── Render Discipline (WEAPONS-ARSENAL-v2 P1-W4, 2026-10-24) ────────
// SPA hard-target verbs: settle barrier, fresh-nav remount, atomic chains.
const browserRenderControl = {
  description:
    "RENDER DISCIPLINE for heavy SPAs (React admin consoles): (1) wait_settled — block until network-quiet + DOM-stable BEFORE acting (stops clicks landing on stale nodes); " +
    "(2) fresh_nav — leave the page and come back to re-mount the app, then settle: use when a control never appears (zombie render) — two fresh loads beat any amount of waiting; " +
    "(3) chain — run open→act→confirm as ONE uninterrupted script with targets re-resolved before every press: required for dialogs/popovers that live <10s. " +
    "Chain stops at the first failure and tells you to rerun the WHOLE chain (partial state is unreliable).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: { type: "string", enum: ["wait_settled", "fresh_nav", "chain"], description: "Render verb" },
      url: { type: "string", description: "For fresh_nav: target URL" },
      passes: {
        type: "number",
        description: "For fresh_nav: remount passes (1-3, default 1; use 2 when a control is still missing)",
      },
      budgetMs: { type: "number", description: "Settle budget ms (default 4000; fresh_nav default 5000)" },
      steps: {
        type: "array",
        description:
          "For chain: [{action:'click',selector},{action:'click_coords',x,y},{action:'type',selector,text},{action:'key_seq',keys:['Enter']},{action:'wait',ms}] — max 12",
        items: { type: "object" },
      },
      gapMs: { type: "number", description: "For chain: gap between steps ms (default 80)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("browser_render_control", args),
};

// ── YOY Bridge — cross-origin iframe lane (W-BRIDGE 2026-10-24) ────
// The MV3 extension (resources/extensions/yoy-bridge) reaches frames CDP
// cannot (OOPIF). This tool drives it through the loopback sidecar.
const browserBridge = {
  description:
    "CROSS-ORIGIN IFRAME lane via the YOY Bridge Chrome extension. Use when the target lives inside an embedded app CDP cannot reach (Shopify T&C apps, embedded checkout, third-party widgets). " +
    "Actions: (1) status — sidecar/token/install state + connection diagnostics; " +
    "(2) call — send one command to EVERY frame (or filter by frameUrlContains): ping | query | click | type. " +
    "click uses the full pointer sequence (React-safe); type uses the native value setter (React-safe). " +
    "Install once: load resources/extensions/yoy-bridge unpacked, set bridgeToken from status, then call ping.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["status", "call"],
        description: "status = diagnostics + token; call = run a frame command",
      },
      command: { type: "string", enum: ["ping", "query", "click", "type"], description: "For call: the frame verb" },
      selector: { type: "string", description: "CSS selector (shadow-piercing on open roots)" },
      text: { type: "string", description: "For type: the text to enter (CJK safe)" },
      submit: { type: "boolean", description: "For type: press Enter after typing" },
      frameUrlContains: {
        type: "string",
        description:
          "Only act in frames whose URL contains this (e.g. 'shopifyapps') — usually you know the app host, not its frame id",
      },
      allFrames: { type: "boolean", description: "Act in every frame (default: top frame only)" },
      timeoutMs: { type: "number", description: "Deadline per call (default 15000)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("browser_bridge", args),
};

// ── SiteConsent — PER-SITE permission to use the user's real browser profile ──
// Closes the loop opened by cdp-nav's consentRequired wall report: that report
// tells the agent to ASK the user "Always allow / Allow once / Not now", but
// until now no tool existed to RECORD the answer, so every grant was lost and
// the same site hit the same wall forever. This is that recording tool.
const browserSiteConsent = {
  description:
    "Per-site permission for using the USER's real browser profile (their logins). Record the user's answer to a consentRequired wall report, list/clear grants. 'always' = standing consent (silent after first grant); 'once' = single use; 'deny' = remembered refusal. Absence of a record is NOT permission.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "set", "clear"],
        description: "list=all stored decisions; set=record the user's answer; clear=forget a site",
      },
      site: { type: "string", description: "For set/clear: the site URL or origin (e.g. https://app.example.com)" },
      decision: {
        type: "string",
        enum: ["always", "once", "deny"],
        description: "For set: the user's answer. always=standing consent; once=this once; deny=never ask again",
      },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("browser_site_consent", args),
};

// ── [cell-loop 2026-12-18] one-call list extraction (browser-use cell-loop parity) ──
// Lives in the governance pack (NOT tool-defs-browser.js): the browser pack is byte-pinned
// by r21-tool-defs-pack-split lineage — new capability = new pack, pin untouched.
const webAgentExtract = {
  description:
    "Extract a structured list from the page in ONE call. Pass the CSS selector of the repeating item (e.g. 'table tbody tr', '.product-card') and optionally {field: sub-selector} — returns every row's text/href in one result instead of a screenshot per row. Read-only; bounded to limit items (default 20, max 100).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: {
        type: "string",
        description: "CSS selector of the repeating item (e.g. 'table tbody tr', 'ul.results li')",
      },
      fields: {
        type: "object",
        description:
          "Optional map of field name -> sub-selector relative to each item; '@attr' reads an attribute of the item itself",
      },
      limit: { type: "number", description: "Max items to return (default 20, hard cap 100)" },
    },
    required: ["selector"],
  }),
  execute: async (args) => execTool("web_agent_extract", args),
};

// ── [cell-loop Phase 2 2026-12-19] bounded declarative sequence (one call = up to 12 steps) ──
// Same pack decision as webAgentExtract: lives in the governance pack so the byte-pinned
// browser pack is untouched. Every step is an existing web_agent_* call, so per-tool
// guards (session, privacy filter, selector heal) still apply. web_agent_click is
// REFUSED inside a batch — the HITL boundary stays one explicit confirm+click pair.
const webAgentBatch = {
  description:
    "Run up to 12 existing web_agent_* steps in ONE call (e.g. navigate -> extract -> scroll -> extract, or fill a multi-field form). Pass steps: [{tool, args}]. Only read-only/low-risk tools are batchable; web_agent_click is refused (needs_confirm) because it may be irreversible — run web_agent_confirm then web_agent_click(force=true) as its own call. Stops at the first failed step and reports the trail.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      steps: {
        type: "array",
        description: "Ordered steps: [{ tool: 'web_agent_navigate', args: { url } }, ...]",
        items: {
          type: "object",
          properties: {
            tool: { type: "string", description: "A batchable web_agent_* tool name" },
            args: { type: "object", description: "Arguments for that tool" },
          },
          required: ["tool"],
        },
      },
    },
    required: ["steps"],
  }),
  execute: async (args) => execTool("web_agent_batch", args),
};

module.exports = {
  webAgentExtract,
  webAgentBatch,
  browserSiteConsent,
  browserTabArbitrate,
  browserTrustedInput,
  browserRenderControl,
  browserBridge,
  browserIdentity,
  safariControl,
  firefoxControl,
};
