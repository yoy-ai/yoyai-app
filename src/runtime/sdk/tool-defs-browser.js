"use strict";
/**
 * tool-defs-browser.js — Browser automation + Browser Agent waves
 * Verbatim zone (tool-defs.js lines 902–1205) — AME Cycle 15 (2026-10-18)
 * Lineage pin: git show 38e4db0486:src/runtime/sdk/tool-defs.js
 */

const { jsonSchema } = require("ai");
const { execTool } = require("./tool-state");

// ── Browser Automation ────────────────────────────────────────────────────────
const webNavigate = {
  description: "Navigate the built-in browser to a URL. Use before web_click/web_type/web_get_text.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      url: { type: "string", description: "Full https:// URL" },
      wait_for: { type: "string", description: "Optional CSS selector to wait for" },
    },
    required: ["url"],
  }),
  execute: async ({ url, wait_for }) => execTool("web_navigate", { url, wait_for }),
};
// ── Element grounding (claude-cu browser-toolset, MIT) ───────────────────────
// Observe first, then act on a ref. The model stops guessing selectors, and a renamed button costs nothing because the
// ref is resolved against the live page rather than a string captured in an earlier turn.
const webObserve = {
  description:
    "List the interactive elements of the current page (buttons, links, fields, headings) with stable refs like ref_3. " +
    "Call this before web_click_ref; the list is what is actually clickable right now.",
  inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: false }),
  execute: async () => {
    const page = await require("../../tools/web-browser-agent").getPage();
    return require("../../tools/web-browser-grounding").observe(page);
  },
};

const webClickRef = {
  description: "Click the element a ref from web_observe points at. Use this instead of guessing a CSS selector.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { ref: { type: "string", description: "A ref from web_observe, e.g. ref_3" } },
    required: ["ref"],
    additionalProperties: false,
  }),
  execute: async ({ ref }) => {
    const page = await require("../../tools/web-browser-agent").getPage();
    return require("../../tools/web-browser-grounding").clickRef(page, ref);
  },
};

const webClick = {
  description: "Click a button, link, or element on current browser page. Find by text, CSS selector, or aria-label.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector, text, or aria-label" },
      wait_after: { type: "number" },
    },
    required: ["selector"],
  }),
  execute: async ({ selector, wait_after }) => execTool("web_click", { selector, wait_after }),
};
const webType = {
  description: "Type text into an input field on current browser page.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector or placeholder" },
      text: { type: "string" },
      clear_first: { type: "boolean" },
    },
    required: ["selector", "text"],
  }),
  execute: async (args) => execTool("web_type", args),
};

const webSelect = {
  description:
    "Choose an option in a dropdown (<select>, combobox, or custom listbox) on the current page. " +
    "Pass value, label, or index — the best match is committed and verified. " +
    "Works in both Your Browser and YOY Browser modes; use it instead of web_click on dropdowns.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector for the <select>/combobox element" },
      value: { type: "string", description: "Option value to commit" },
      label: { type: "string", description: "Visible option text (exact or partial)" },
      index: { type: "number", description: "Zero-based option index" },
    },
    required: ["selector"],
  }),
  execute: async (args) => execTool("web_select", args),
};
// [2026-12-24 WEB-UPLOAD] attach local files to a file input — no OS dialog,
// works in the backend headless browser and the CDP (real Chrome) lane.
const webUpload = {
  description:
    'Attach local files to a file input (<input type="file">) on the current page. ' +
    "Pass absolute local file paths. The input is found either by the optional CSS " +
    "selector, or — when selector is omitted — by auto-discovery (document, open " +
    "shadow roots and same-origin iframes). The files are set directly on the input " +
    "(no OS file-chooser dialog), then input/change events are fired and the " +
    "attachment is verified. Use this instead of web_click on an upload button.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: {
        type: "string",
        description: "Optional CSS selector for the <input type=file>. Omit to auto-discover the page's file input.",
      },
      filePaths: {
        type: "array",
        items: { type: "string" },
        description: "Absolute paths of local files to attach (max 20)",
      },
    },
    required: ["filePaths"],
  }),
  execute: async (args) => execTool("web_upload", args),
};
// [2026-12-24 WEB-DRAGDROP] trusted drag & drop between two viewport points.
// The engine (cdp-browser.dragDropTo -> drag-drop.js, with a JS-synthesis
// fallback) already existed but NO tool exposed it, so every "drag this onto
// that" step (file drop zones, kanban, sliders, sortable lists) had no primitive.
const webDragDrop = {
  description:
    "Drag from one viewport point to another using trusted mouse events " +
    "(DragEvent/Input.dispatchDragEvent). Works on drag-and-drop widgets: file " +
    "drop zones, kanban boards, sliders, sortable lists. Coordinates are CSS " +
    "pixels in the viewport. To carry data, pass data as [{ mimeType, data }].",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      fromX: { type: "number", description: "Start X, viewport CSS pixels" },
      fromY: { type: "number", description: "Start Y, viewport CSS pixels" },
      toX: { type: "number", description: "End X, viewport CSS pixels" },
      toY: { type: "number", description: "End Y, viewport CSS pixels" },
      step: { type: "number", description: "Interpolation steps (default 8)" },
      dwell: { type: "number", description: "Hover dwell before drop, ms (default 80)" },
      data: {
        type: "array",
        items: {
          type: "object",
          properties: {
            mimeType: { type: "string" },
            data: { type: "string" },
          },
        },
        description: "Optional drag payload items [{ mimeType, data }]",
      },
      filePaths: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional absolute local file paths carried in the drag (CDP dragData.files) — use this to drop a real file on a file drop zone.",
      },
    },
    required: ["fromX", "fromY", "toX", "toY"],
  }),
  execute: async (args) => execTool("web_drag_drop", args),
};
const webGetText = {
  description: "Extract readable text from current browser page or a CSS section.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { selector: { type: "string" }, max_chars: { type: "number" } },
    required: [],
  }),
  execute: async (args) => execTool("web_get_text", args),
};
const webScreenshot = {
  description: "Screenshot current browser page. Returns image.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { selector: { type: "string" }, full_page: { type: "boolean" }, path: { type: "string" } },
    required: [],
  }),
  execute: async (args) => execTool("web_screenshot", args),
};
const webGetHtml = {
  description: "Get raw HTML from current browser page. For scraping tables, structured data.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { selector: { type: "string" }, max_chars: { type: "number" } },
    required: [],
  }),
  execute: async (args) => execTool("web_get_html", args),
};
const webSearchGoogle = {
  description: "Search Google via browser. More thorough than web_search for niche/regional results.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { query: { type: "string" }, count: { type: "number" } },
    required: ["query"],
  }),
  execute: async ({ query, count = 5 }) => execTool("web_search_google", { query, count }),
};
const webExtractLinks = {
  description: "Extract all hyperlinks from current browser page.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { selector: { type: "string" }, filter: { type: "string" } },
    required: [],
  }),
  execute: async (args) => execTool("web_extract_links", args),
};
const webWaitFor = {
  description: "Wait for an element or text to appear on current browser page.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { selector: { type: "string" }, timeout_ms: { type: "number" } },
    required: ["selector"],
  }),
  execute: async (args) => execTool("web_wait_for", args),
};

// ── Browser Agent (Privacy-Safe Headed Automation) ────────────────────────────
const webAgentStart = {
  description:
    "Start a browser agent session. tier: isolated (YOY sandbox) or live (user's real browser with autofill — passwords/cards never read by YOY). Use for booking, buying, form filling.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      tier: {
        type: "string",
        enum: ["isolated", "live"],
        description: "isolated=YOY's own browser; live=user's real Chrome/Edge with autofill",
      },
      url: { type: "string", description: "Optional starting URL" },
    },
    required: [],
  }),
  execute: async (args) => execTool("web_agent_start", args),
};
const webAgentNavigate = {
  description: "Navigate agent browser to a URL. Returns page title and visible interactive elements.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { url: { type: "string", description: "Full URL to navigate to" } },
    required: ["url"],
  }),
  execute: async ({ url }) => execTool("web_agent_navigate", { url }),
};
const webAgentScreenshot = {
  description: "Screenshot agent browser. Sensitive fields (passwords, cards) are auto-blacked out.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_screenshot", {}),
};
const webAgentClick = {
  description:
    "Click an element in agent browser. Include label (visible text) — irreversible actions (Buy/Submit/Book) are blocked until web_agent_confirm is called first.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector" },
      label: { type: "string", description: "Visible text of the element (e.g. 'Buy Now', 'Confirm Booking')" },
      force: {
        type: "boolean",
        description: "Set to true ONLY after web_agent_confirm has been called and user approved",
      },
    },
    required: ["selector"],
  }),
  execute: async (args) => execTool("web_agent_click", args),
};
const webAgentAutofill = {
  description:
    "Trigger browser autofill on a field without reading it. Use for passwords and card fields — value never reaches YOY.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: {
        type: "string",
        description:
          "CSS selector of the field to autofill (e.g. 'input[type=password]', 'input[autocomplete=cc-number]')",
      },
    },
    required: ["selector"],
  }),
  execute: async ({ selector }) => execTool("web_agent_autofill", { selector }),
};
const webAgentType = {
  description: "Type text into a field in agent browser. Use web_agent_autofill for passwords/cards.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector of the input field" },
      text: { type: "string", description: "Text to type" },
    },
    required: ["selector", "text"],
  }),
  execute: async ({ selector, text }) => execTool("web_agent_type", { selector, text }),
};
const webAgentConfirm = {
  description:
    "REQUIRED before any irreversible action (Buy, Book, Submit, Pay). Shows user a summary and waits for explicit approval.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      summary: {
        type: "string",
        description: "Plain-language description of what is about to be submitted/purchased/booked",
      },
      action: { type: "string", description: "Action label, e.g. 'Confirm Booking', 'Place Order'" },
      details: { type: "object", description: "Key details: price, date, name, etc." },
    },
    required: ["summary", "action"],
  }),
  execute: async (args) => execTool("web_agent_confirm", args),
};
const webAgentStatus = {
  description: "Get the current browser agent session status — tier, current URL, privacy filter state.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_status", {}),
};
const webAgentStop = {
  description: "Close the browser agent session. Call when task is complete.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_stop", {}),
};
// [BU-gap U2 2026-11-29] downloads enumeration (browser-use downloads() mirror)
const webAgentDownloads = {
  description:
    "Enumerate downloads observed in this browser agent session (URL, filename). CHECK this list before re-clicking any download control.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_downloads", {}),
};

// ── Browser Agent Wave 4 (Smart Fill, Select, Scroll, Price Monitor) ─────────
const webAgentSmartFill = {
  description:
    "One-shot form fill: scans all fields, fills from saved profile, triggers autofill for sensitive fields. Use at checkout/booking forms.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_smart_fill", {}),
};
const webAgentSelect = {
  description: "Select a dropdown option in agent browser. Match by visible label or value.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector of the <select> element" },
      value: { type: "string", description: "Option value attribute" },
      label: { type: "string", description: "Visible option text (preferred over value)" },
    },
    required: ["selector"],
  }),
  execute: async (args) => execTool("web_agent_select", args),
};
const webAgentScroll = {
  description: "Scroll the page or to an element. Use for below-fold content or lazy-loaded items.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      selector: { type: "string", description: "CSS selector to scroll into view (optional)" },
      direction: {
        type: "string",
        enum: ["down", "up", "top", "bottom"],
        description: "Scroll direction (default: down)",
      },
      distance: { type: "number", description: "Pixels to scroll (default: 500, ignored when direction=top/bottom)" },
    },
    required: [],
  }),
  execute: async (args) => execTool("web_agent_scroll", args),
};
const webAgentPriceMonitor = {
  description:
    "Monitor product prices. action: start (url+selector+targetPrice+direction), check (all now), list, stop (id).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "check", "list", "stop"], description: "What to do" },
      url: { type: "string", description: "Page URL containing the price element" },
      selector: {
        type: "string",
        description: "CSS selector of the price text element (e.g. '.price', '#product-price', 'span.a-price-whole')",
      },
      targetPrice: { type: "number", description: "Price threshold to alert on" },
      direction: {
        type: "string",
        enum: ["below", "above", "any"],
        description: "Alert when price is below/above/any-change (default: below)",
      },
      currency: { type: "string", description: "Currency symbol for display (default: $)" },
      id: { type: "string", description: "Monitor ID (required for action=stop)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("web_agent_price_monitor", args),
};

// ── Browser Agent Wave 3 (CAPTCHA + Profile + Checkpoints) ───────────────────
const webAgentCheckCaptcha = {
  description:
    "Check for CAPTCHA on current page. If found, pauses and asks user to solve it. Call after navigating on e-commerce/booking sites.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_check_captcha", {}),
};
const webAgentFillProfile = {
  description:
    "Fill form fields from user's saved profile (name, email, address). Never touches passwords or card fields.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      fieldMap: {
        type: "object",
        description: "Optional: custom CSS selector → profile key mapping if the site uses unusual field names",
      },
    },
    required: [],
  }),
  execute: async (args) => execTool("web_agent_fill_profile", args),
};
const webAgentCheckpoint = {
  description: "Save current task progress so it can be resumed if interrupted. Call after each major completed step.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      task: { type: "string", description: "Overall task description" },
      step: { type: "number", description: "Current step number" },
      totalSteps: { type: "number", description: "Total steps in task" },
      description: { type: "string", description: "What was just completed" },
      completedSteps: { type: "array", items: { type: "string" }, description: "List of completed step descriptions" },
    },
    required: ["task", "step"],
  }),
  execute: async (args) => execTool("web_agent_checkpoint", args),
};
const webAgentResume = {
  description: "Check for a saved task checkpoint to resume. Call at session start.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("web_agent_resume", {}),
};

module.exports = {
  webObserve,
  webClickRef,
  webNavigate,
  webClick,
  webType,
  webSelect,
  webUpload,
  webDragDrop,
  webGetText,
  webScreenshot,
  webGetHtml,
  webSearchGoogle,
  webExtractLinks,
  webWaitFor,
  webAgentStart,
  webAgentNavigate,
  webAgentScreenshot,
  webAgentClick,
  webAgentAutofill,
  webAgentType,
  webAgentConfirm,
  webAgentStatus,
  webAgentStop,
  webAgentDownloads,
  webAgentSmartFill,
  webAgentSelect,
  webAgentScroll,
  webAgentPriceMonitor,
  webAgentCheckCaptcha,
  webAgentFillProfile,
  webAgentCheckpoint,
  webAgentResume,
};
