"use strict";
/**
 * tool-defs-desktop.js — Desktop control + clipboard + CLI-anything
 * Verbatim zone (tool-defs.js lines 1206–1410) — AME Cycle 15 (2026-10-18)
 * Lineage pin: git show 38e4db0486:src/runtime/sdk/tool-defs.js
 */

const { jsonSchema } = require("ai");
const path = require("path");
const { getPath } = require("../paths");
const { execTool } = require("./tool-state");

// ── Desktop Control ────────────────────────────────────────────────────────────
const pressKey = {
  description: "Press a keyboard key or shortcut globally. E.g. Enter, Escape, ctrl+c, cmd+v, F5.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { key: { type: "string", description: "Key or combo: 'Enter','ctrl+c','cmd+v','F5'" } },
    required: ["key"],
  }),
  execute: async ({ key }) => execTool("press_key", { key }),
};
const mouseClick = {
  description:
    "Click at screen X,Y coordinates. Prefer a11y_click({ref}) — it needs no coordinates and cannot drift. Use raw coordinates ONLY when the target has no accessible name (canvas, custom-drawn UI); in that case get the point from a11y_find bounds or perceive(), not from eyeballing a screenshot.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      x: { type: "number" },
      y: { type: "number" },
      button: { type: "string" },
      double: { type: "boolean" },
    },
    required: ["x", "y"],
  }),
  execute: async (args) => execTool("mouse_click", args),
};
const listActionRecipes = {
  description:
    "List saved action recipes — sequences of desktop actions that the verify loop CONFIRMED worked " +
    "(real screen change). Use proven coordinates/flows to skip re-doing perceive/vision cycles for " +
    "repeat tasks. Advisory only: always verify results with perceive() after replaying, and prefer " +
    "a11y/a11y_click when UI elements have stable names.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {},
  }),
  execute: async () => execTool("list_action_recipes", {}),
};
const searchFailures = {
  description:
    "Search this agent's past tool-failure patterns BEFORE risky or repeated calls. " +
    "Returns deduplicated failure history (tool + error + count + recovered flag) with guidance. " +
    "RECOVERED means the exact approach previously failed but was eventually solved — reuse that args shape. " +
    "UNRESOLVED means avoid repeating the same args. Query by tool name, error keywords, or leave empty for top patterns.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: { type: "string", description: "Keywords: tool name, error fragment (e.g. 'shell timeout', 'getPath')" },
      limit: { type: "number", description: "Max patterns to return (default 10, max 25)" },
      includeRecovered: {
        type: "boolean",
        description: "Include recovered patterns (default true — recovered is valuable)",
      },
    },
    required: [],
  }),
  execute: async (args) => execTool("search_failures", args || {}),
};
const mouseScroll = {
  description: "Scroll mouse wheel in any app.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      x: { type: "number" },
      y: { type: "number" },
      direction: { type: "string" },
      amount: { type: "number" },
    },
    required: [],
  }),
  execute: async (args) => execTool("mouse_scroll", args),
};
const moveMouse = {
  description: "Move cursor to X,Y to hover and reveal dropdowns/tooltips.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { x: { type: "number" }, y: { type: "number" } },
    required: ["x", "y"],
  }),
  execute: async ({ x, y }) => execTool("move_mouse", { x, y }),
};
const mouseDrag = {
  description: "Drag from one screen position to another. For drag-and-drop, resize.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      from_x: { type: "number" },
      from_y: { type: "number" },
      to_x: { type: "number" },
      to_y: { type: "number" },
    },
    required: ["from_x", "from_y", "to_x", "to_y"],
  }),
  execute: async (args) => execTool("mouse_drag", args),
};
const focusWindow = {
  description: "Bring a specific app window to front before interacting with it.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { title: { type: "string", description: "App window title or partial title" } },
    required: ["title"],
  }),
  execute: async ({ title }) => execTool("focus_window", { title }),
};
const getWindows = {
  description: "List all open application windows with titles and positions.",
  inputSchema: jsonSchema({ type: "object", properties: { filter: { type: "string" } }, required: [] }),
  execute: async (args) => execTool("get_windows", args),
};
const fillField = {
  description: "Fill a form field in a native desktop app by accessibility label.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { label: { type: "string" }, value: { type: "string" }, app: { type: "string" } },
    required: ["label", "value"],
  }),
  execute: async (args) => execTool("fill_field", args),
};
const getMousePosition = {
  description: "Get current mouse cursor X,Y position.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("get_mouse_position", {}),
};
const keyboardType = {
  description: "Type text at current cursor position in any app.",
  inputSchema: jsonSchema({ type: "object", properties: { text: { type: "string" } }, required: ["text"] }),
  execute: async ({ text }) => execTool("keyboard_type", { text }),
};

// ── Clipboard ─────────────────────────────────────────────────────────────────
// [Wave 9 Cleanup] Removed: setVolume, getVolume, setBrightness, getBrightness — redundant per Boss directive
const clipboardRead = {
  description: "Read current system clipboard content — what user has copied.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("clipboard_read", {}),
};
const clipboardWrite = {
  description: "Write text to clipboard so user can paste anywhere. Always pair with save_file.",
  inputSchema: jsonSchema({ type: "object", properties: { text: { type: "string" } }, required: ["text"] }),
  execute: async ({ text }) => execTool("clipboard_write", { text }),
};

// ── CLI-Anything (Local Creative Tools) ───────────────────────────────────────
const createDiagram = {
  description:
    "Generate diagram as PNG (Mermaid) — DEFAULT ENGINE for ALL relationship diagrams: flowchart, sequence, Gantt, ER, class, state, pie, mindmap, org chart, architecture, C4. Auto-layout adapts to any label length. Always generate — never just describe. Use create_diagram_drawio ONLY for cloud icons, floor plans, or pixel-precise layouts.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      type: { type: "string", description: "flowchart|sequence|gantt|erDiagram|classDiagram|pie|mindmap" },
      definition: { type: "string", description: "Mermaid syntax" },
      title: { type: "string" },
    },
    required: ["type", "definition"],
  }),
  execute: async (args) => execTool("create_diagram", args),
};
const editImage = {
  description:
    "Edit images — resize, crop, rotate, text_overlay, convert, composite, adjust (local, in-process Sharp) or ai_edit (OpenAI/Stability, requires key). input_path MUST be an existing file — verify the path exists first; editing never creates the input.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      input_path: { type: "string", description: "Absolute path to the source image file (must exist)." },
      operation: {
        type: "string",
        description: "ai_edit|resize|crop|rotate|text_overlay|convert|composite|adjust",
      },
      output_path: {
        type: "string",
        description:
          "Absolute path for the output image. Optional — defaults to <input>_edited.<ext> beside the source.",
      },
      params: { type: "object", description: "Extra parameters for local ops (e.g. width/height for resize)." },
      edit_prompt: {
        type: "string",
        description: "For ai_edit only. Describe the change: 'remove background', 'make sky blue', etc.",
      },
    },
    required: ["input_path", "operation"],
  }),
  execute: async (args) => execTool("edit_image", args),
};
const createDocument = {
  description:
    "Create Word/ODT/PDF/XLSX/PPTX documents using Python libraries (python-docx, openpyxl, python-pptx, fpdf2) — local, no Office needed. Markdown content. INLINE PHOTOS (docx only): write IMAGE_QUERY[english search terms] on its own line where a real photo would enhance the doc (travel/food/places/products, e.g. IMAGE_QUERY[hakuba ski resort winter]). Placeholders are auto-replaced with curated web photos + photographer credit. Max 3 per document; NEVER for code, contracts, or private content. For reading/editing existing Office files, use LibreOffice app via app_control.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      title: { type: "string" },
      content: { type: "string" },
      output_path: { type: "string" },
      format: {
        type: "string",
        description: "docx|odt|xlsx|ods|pptx|odp|pdf (all via Python libraries, no external apps required)",
      },
      template: {
        type: "string",
        description:
          "Visual style preset: professional | modern | executive | minimal | creative (default: professional)",
      },
    },
    required: ["title", "content", "format"],
  }),
  execute: async (args) => execTool("create_document", args),
};
const yoyHealthCheck = {
  description: "Full YOY capability health probe: tool availability, telemetry, API status.",
  inputSchema: jsonSchema({ type: "object", properties: {} }),
  execute: async () => execTool("yoy_health_check", {}),
};
const fileDialog = {
  description:
    "Detect, fill or safely dismiss a native OS file dialog (macOS NSOpenPanel/NSSavePanel). " +
    "The browser lane cannot touch a native dialog — while one is open the page is frozen. " +
    "action='probe' (default) reports whether one is frontmost; " +
    "action='fill' TYPES your absolute path into the panel and accepts it (⌘⇧G → path → ⏎ → ⏎) — pass path='/abs/file.pdf'; " +
    "action='cancel' dismisses it safely without typing anything. " +
    "Prefer web_upload (DOM.setFileInputFiles — never needs the OS dialog) when the page has a file input; " +
    "use action='fill' when the site opens a real native panel or a drag-onto-page widget is blocking the page.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        description:
          "'probe' (read-only check), 'fill' (type path into the panel + accept) or 'cancel' (safe dismiss) — default 'probe'",
      },
      path: {
        type: "string",
        description: "Absolute path of the file to attach — required when action='fill'",
      },
    },
  }),
  execute: async (args) => execTool("file_dialog", args),
};
const findLocalFile = {
  description:
    "Resolve a local file the user mentioned to absolute path(s) using macOS Spotlight (mdfind). " +
    "Returns ranked candidates (exact name match first, then most recent) with size and mtime. " +
    "Call this BEFORE web_upload when you need a path you were not given — never guess a path. " +
    "Pass 'in' to narrow the search to one folder.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: { type: "string", description: "File name or fragment, e.g. 'invoice march.pdf' or 'quote'" },
      in: { type: "string", description: "Optional absolute folder to search inside" },
      limit: { type: "number", description: "Max candidates to return (default 12, max 50)" },
    },
    required: ["query"],
  }),
  execute: async (args) => execTool("find_local_file", args),
};

module.exports = {
  pressKey,
  findLocalFile,
  mouseClick,
  listActionRecipes,
  searchFailures,
  mouseScroll,
  moveMouse,
  mouseDrag,
  focusWindow,
  getWindows,
  fillField,
  getMousePosition,
  keyboardType,
  clipboardRead,
  clipboardWrite,
  createDiagram,
  editImage,
  createDocument,
  yoyHealthCheck,
  fileDialog,
};
