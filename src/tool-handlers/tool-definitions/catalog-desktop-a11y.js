/**
 * Tool catalog — Accessibility / Perception
 * [AME] byte-verbatim A11y and Perception band extracted from catalog-desktop.js
 */
module.exports = [
  // ── A11y Tree (macOS Accessibility) ──
  {
    type: "function",
    function: {
      name: "a11y_snapshot",
      description:
        "Get the accessibility tree of an app — structured UI elements with roles, labels, positions. Much more precise than screenshot-based targeting.",
      parameters: {
        type: "object",
        properties: {
          app: {
            type: "string",
            description: "App name (default: frontmost app)",
          },
          depth: {
            type: "number",
            description: "Max tree depth (default: 5)",
          },
          interactive: {
            type: "boolean",
            description: "Only interactive elements (buttons, fields, etc.)",
          },
          forceRefresh: {
            type: "boolean",
            description:
              "Bypass the 2s snapshot cache and force a fresh scan (use after UI changes you made outside a11y_click/a11y_type)",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "a11y_find",
      description:
        "Find UI elements by description (e.g. 'Save button', 'email field'). Returns position and ref for precise clicking.",
      parameters: {
        type: "object",
        properties: {
          description: {
            type: "string",
            description: "What to find (e.g. 'Save button', 'search field', 'Cancel')",
          },
          app: {
            type: "string",
            description: "App name (default: frontmost)",
          },
        },
        required: ["description"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "a11y_click",
      description:
        "Click a UI element by description using accessibility tree — pixel-perfect, no coordinate guessing.",
      parameters: {
        type: "object",
        properties: {
          description: {
            type: "string",
            description: "What to click (e.g. 'File menu', 'Save button', 'Send')",
          },
          app: {
            type: "string",
            description: "App name (default: frontmost)",
          },
          goal: {
            type: "string",
            description:
              "Optional: the user goal this click is part of. When set, a completion judge verifies the click actually advanced it (extra LLM call).",
          },
        },
        required: ["description"],
      },
    },
  },
  // ── Perception: Unified Screen Understanding ──
  {
    type: "function",
    function: {
      name: "perceive",
      description:
        "See and understand the screen. Combines accessibility tree (fast, precise) with GPT-4o vision (sees everything). Returns interactive elements with positions. Use BEFORE clicking or typing to find the right targets.",
      parameters: {
        type: "object",
        properties: {
          description: {
            type: "string",
            description: "What to find (e.g. 'Save button', 'email field'). Omit to get full screen context.",
          },
          app: {
            type: "string",
            description: "Target app name (default: frontmost)",
          },
          forceRefresh: {
            type: "boolean",
            description: "Force refresh cache (default: false)",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "desktop_agent",
      description:
        "Enter autonomous desktop mode for complex multi-step tasks. Provides initial screen perception and instructions. The LLM then uses perceive/a11y/mouse/keyboard tools in a loop to complete the task. Use for tasks like 'Open Word and write a letter' or 'Find and download a file from the web'.",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "The autonomous task to perform (e.g., 'Open Safari and go to google.com')",
          },
          maxSteps: {
            type: "number",
            description: "Maximum steps before stopping (default 15)",
          },
          perceiveFirst: {
            type: "boolean",
            description: "Auto-perceive screen before starting (default true)",
          },
        },
        required: ["task"],
      },
    },
  },
  // ── Desktop verify lane (P15-005) — window-targeted pixel verification ──
  {
    type: "function",
    function: {
      name: "desktop_verify",
      description:
        "Verify a desktop action actually changed what it should — window-targeted pixel diff (CJK-safe) with OCR fallback. Ops: window (locate a window rect by title or pid), verify (capture -> wait -> capture -> pixel diff), diff (compare two base64 PNG screenshots).",
      parameters: {
        type: "object",
        properties: {
          op: { type: "string", description: "window | verify | diff (default: verify)" },
          window: { type: "string", description: "Window title substring or pid (op: window)" },
          region: { type: "object", description: "Region {x,y,w,h} to compare (optional)" },
          before: { type: "string", description: "Base64 PNG before (op: diff)" },
          after: { type: "string", description: "Base64 PNG after (op: diff)" },
          keywords: {
            type: "array",
            items: { type: "string" },
            description: "English OCR keywords expected on screen",
          },
          waitMs: { type: "number", description: "Wait before the after-capture (default 400)" },
          threshold: { type: "number", description: "Per-channel diff tolerance 0-255 (default 24)" },
        },
        required: [],
      },
    },
  },
];
