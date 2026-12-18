/**
 * Tool catalog — Desktop Control / Clipboard / Save Policy / Mouse & Keyboard / A11y / Perception
 * [AME u210] byte-verbatim slice of tool-definitions.js L8-667 (sha d2ab8fc15935f2ff)
 * [AME C605] File Operations band L77-277 extracted byte-verbatim to ./catalog-desktop-file-ops.js (band sha256 7e9c79d11f2b417c7ed0c2e06a3b23258f44ac5540d30afa0564e20d0ab982eb)
 */
module.exports = [
  // ── Desktop Control ──
  {
    type: "function",
    function: {
      name: "take_screenshot",
      description:
        'Screenshot the screen, returns the file path. Default = full screen. LAST RESORT, NOT a routine step: read state first via a11y_snapshot/a11y_find/perceive or the DOM (web_get_text) — screenshot only when the answer genuinely needs pixels (canvas/WebGL content, visual proof, colour/layout verification). PRECISION: pass x/y/width/height (LOGICAL screen pixels — the exact same coordinate space that perceive, a11y_find, get_windows and mouse_click use) to capture ONLY that rectangle at native resolution, so small text, a single sign, a chart axis or one UI panel is actually readable instead of being lost in a whole-screen downscale. Pass scale 2-4 to upscale the crop for tiny text. Pass grid:true to overlay a labelled coordinate grid when you need to know WHERE something is before you click it. Pass app:"Safari" to capture just that window. Prefer region over full-screen whenever you already know the target area.',
      parameters: {
        type: "object",
        properties: {
          x: {
            type: "number",
            description: "Left edge in logical screen pixels (same space as perceive coords).",
          },
          y: { type: "number", description: "Top edge in logical screen pixels." },
          width: { type: "number", description: "Region width in logical pixels." },
          height: { type: "number", description: "Region height in logical pixels." },
          scale: {
            type: "number",
            description: "Upscale multiplier for the crop, 1-6. Use 2-3 for small text.",
          },
          grid: {
            type: "boolean",
            description: "Overlay a labelled coordinate grid so exact positions can be read off the image.",
          },
          app: {
            type: "string",
            description: "Capture only this application's front window bounds.",
          },
          needPixels: {
            type: "boolean",
            description:
              "Declare a GENUINE pixel need (canvas/WebGL content, colour, visual regression, layout proof). Recommended only when structured state (a11y/DOM) cannot answer. Without it, the Perception Governor answers from fresh structured state instead of capturing.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell_exec",
      description: "Run shell command. macOS/Linux: bash/zsh. Windows: PowerShell.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run" },
          reason: {
            type: "string",
            description: "Why no built-in tool was suitable",
          },
        },
        required: ["command", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "open_url",
      description: "Fetch URL content. Optionally open in browser. https:// only.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "https:// URL to fetch" },
          open_browser: {
            type: "boolean",
            description: "If true, open in browser",
          },
        },
        required: ["url"],
      },
    },
  },

  ...require("./catalog-desktop-file-ops"),

  // ── Clipboard ──
  {
    type: "function",
    function: {
      name: "clipboard_read",
      description: "Read clipboard text. Only when user asks.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "clipboard_write",
      description: "Write text to clipboard. Pair with save_file.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Text to copy" },
        },
        required: ["text"],
      },
    },
  },

  // ── Save Policy Phase 3 (Sep 2026) — the ONLY sanctioned way to put a copy on Desktop ──
  {
    type: "function",
    function: {
      name: "duplicate_to_desktop",
      description:
        "Copy an existing workspace file to the user's Desktop (extra convenience copy). The workspace master copy is NEVER moved or deleted. Use ONLY after the file already exists in workspace. Never use this to create a file from content — use save_file first.",
      parameters: {
        type: "object",
        properties: {
          filePath: {
            type: "string",
            description: "Absolute path of the source file (must exist, ideally inside workspace)",
          },
          newName: {
            type: "string",
            description: "Optional different filename for the Desktop copy",
          },
        },
        required: ["filePath"],
      },
    },
  },

  // ── Mouse & Keyboard ──
  {
    type: "function",
    function: {
      name: "keyboard_type",
      description:
        "Type text via keyboard. Read current state with DOM/a11y first; use screenshot only when pixel-level confirmation is genuinely required. Use web_type for web.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Text to type" },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_mouse",
      description:
        "Move cursor to x,y. Prefer DOM/a11y-derived geometry; use screenshot only when structured state cannot locate the target.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "number", description: "X coordinate" },
          y: { type: "number", description: "Y coordinate" },
        },
        required: ["x", "y"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mouse_click",
      description:
        "Click at x,y. Prefer a11y_click or DOM-derived targeting; use coordinates only when structured targeting is unavailable. Use web_click for web.",
      parameters: {
        type: "object",
        properties: {
          x: { type: "number", description: "X coordinate" },
          y: { type: "number", description: "Y coordinate" },
          button: {
            type: "string",
            description: "Button: left|right|middle",
          },
          doubleClick: { type: "boolean", description: "Double-click" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mouse_scroll",
      description: "Scroll mouse wheel.",
      parameters: {
        type: "object",
        properties: {
          amount: { type: "number", description: "Scroll notches" },
          direction: {
            type: "string",
            enum: ["up", "down"],
            description: "Direction",
          },
        },
        required: ["amount", "direction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "press_key",
      description:
        "Press key or combo. e.g. Enter, ctrl+c, cmd+v, F5. macOS: cmd+n/t/w/o are refused while Finder is the frontmost (idle) app — focus your target app first (focus_window) or use keyboard_type with app=.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Key or combo" },
        },
        required: ["key"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mouse_drag",
      description:
        "Drag from x1,y1 to x2,y2. Prefer structured state for locating endpoints; use screenshot only for genuine pixel/canvas interactions.",
      parameters: {
        type: "object",
        properties: {
          fromX: { type: "number", description: "Start X" },
          fromY: { type: "number", description: "Start Y" },
          toX: { type: "number", description: "End X" },
          toY: { type: "number", description: "End Y" },
        },
        required: ["fromX", "fromY", "toX", "toY"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "focus_window",
      description: "Focus window by title. Use before mouse/keyboard ops.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Window title (partial match)",
          },
        },
        required: ["title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_windows",
      description: "List open windows with titles and positions.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },

  ...require("./catalog-desktop-a11y"),

  {
    type: "function",
    function: {
      name: "generate_image",
      description: "Generate AI image from text. Auto-displays in chatroom.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Image description" },
          size: {
            type: "string",
            enum: ["1024x1024", "1024x1792", "1792x1024"],
            description: "Image size",
          },
          style: { type: "string", description: "vivid or natural" },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_video",
      description: "Generate short AI video (3-10s). Auto-displays.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Video description" },
          duration: { type: "number", description: "Seconds (optional)" },
          style: { type: "string", description: "Style hint (optional)" },
          imageUrl: {
            type: "string",
            description:
              "Image URL or path for image-to-video generation (optional). Use when user wants to animate/convert a static image into a video.",
          },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_music",
      description: "Generate AI music/audio. Describe genre, mood, instruments.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "Music description" },
          duration: { type: "number", description: "Seconds (optional)" },
          style: {
            type: "string",
            description: "Style override (optional)",
          },
        },
        required: ["prompt"],
      },
    },
  },

  // ── Video Editing (V2V) ──
  {
    type: "function",
    function: {
      name: "edit_video",
      description:
        "Edit existing video using AI (video-to-video). Change background, style, action, or apply visual effects. Requires a video file path or URL. Supported providers: OpenAI Sora 2, Google Veo 3, Kling (via fal), Runway Gen-4.5.",
      parameters: {
        type: "object",
        properties: {
          videoUrl: { type: "string", description: "Video file path or URL to edit" },
          prompt: {
            type: "string",
            description: "Edit instructions — describe what to change (background, style, action, effects)",
          },
          style: { type: "string", description: "Style hint (optional)" },
        },
        required: ["videoUrl", "prompt"],
      },
    },
  },
];
