"use strict";
/**
 * YOY App Capability Map — extended macOS app coverage [AME C569]
 * ─────────────────────────────────────────────────────────────────────────────
 * Extracted VERBATIM from app-capability-map.js (2026-11-02, AME C569).
 * Pure data family: EXPANDED_MAC_APPS + the generic _mkApp entry builder, plus
 * the AppleScript double-quote escaper _q (shared with the host capability map,
 * which imports it — single definition, no duplication).
 * No I/O, no side effects: merged into APP_CAPABILITY_MAP by the host facade at
 * module load, so consumers still see one complete map via the host export.
 */
// String escaper for AppleScript double-quoted context (hoisted — available throughout module)
function _q(s) {
  return String(s || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "");
}

const EXPANDED_MAC_APPS = {
  "Final Cut Pro": {
    method: "applescript",
    actions: {
      open: () => 'tell application "Final Cut Pro" to activate',
      import: ({ file = "" }) => 'tell application "Final Cut Pro" to import POSIX file "' + file + '"',

      quit: () => 'tell application "Final Cut Pro" to quit',
      is_running: () => 'application "Final Cut Pro" is running',
    },
    actionMeta: {
      open: { description: "Activate Final Cut Pro", params: [] },
      import: {
        description: "Import media file",
        params: [{ name: "file", description: "File path", optional: false }],
      },

      quit: { description: "Quit Final Cut Pro", params: [] },
      is_running: { description: "Check whether Final Cut Pro is running", params: [] },
    },
    description: "Control Final Cut Pro — import media, activate",
  },
  "Logic Pro": {
    method: "applescript",
    actions: {
      open: () => 'tell application "Logic Pro" to activate',
      play: () => 'tell application "Logic Pro" to play',
      stop: () => 'tell application "Logic Pro" to stop',

      quit: () => 'tell application "Logic Pro" to quit',
      is_running: () => 'application "Logic Pro" is running',
    },
    actionMeta: {
      open: { description: "Activate Logic Pro", params: [] },
      play: { description: "Start playback", params: [] },
      stop: { description: "Stop playback", params: [] },

      quit: { description: "Quit Logic Pro", params: [] },
      is_running: { description: "Check whether Logic Pro is running", params: [] },
    },
    description: "Control Logic Pro — play, stop, activate",
  },
  "Pixelmator Pro": {
    method: "applescript",
    actions: {
      open: () => 'tell application "Pixelmator Pro" to activate',
      open_file: ({ file = "" }) => 'tell application "Pixelmator Pro" to open POSIX file "' + file + '"',

      quit: () => 'tell application "Pixelmator Pro" to quit',
      is_running: () => 'application "Pixelmator Pro" is running',
    },
    actionMeta: {
      open: { description: "Activate Pixelmator Pro", params: [] },
      open_file: {
        description: "Open image file",
        params: [{ name: "file", description: "Image path", optional: false }],
      },

      quit: { description: "Quit Pixelmator Pro", params: [] },
      is_running: { description: "Check whether Pixelmator Pro is running", params: [] },
    },
    description: "Control Pixelmator Pro — open images",
  },
  Xcode: {
    method: "powershell",
    actions: {
      open: () => "open -a Xcode",
      build: ({ project = "" }) => 'xcodebuild -project "' + project + '"',
      test: ({ project = "" }) => 'xcodebuild test -project "' + project + '"',
    },
    actionMeta: {
      open: { description: "Open Xcode", params: [] },
      build: {
        description: "Build Xcode project",
        params: [{ name: "project", description: "Project path", optional: false }],
      },
      test: { description: "Run tests", params: [{ name: "project", description: "Project path", optional: false }] },
    },
    description: "Control Xcode — build, test, open",
  },
};

// ── Extended app coverage — parity with Windows powershell-app-map ──────────
// Added 2026-10-25 (Boss directive): every popular app present on the Windows
// map must also be controllable here on macOS. Generic AppleScript entry gives
// open / quit / is_running for free; app-specific actions are layered on top.
function _mkApp(displayName, description, extraActions, extraMeta) {
  const ea = extraActions || {};
  const em = extraMeta || {};
  return {
    method: "applescript",
    actions: Object.assign(
      {
        open: () => `tell application "${displayName}" to activate`,
        quit: () => `tell application "${displayName}" to quit`,
        is_running: () => `application "${displayName}" is running`,
      },
      ea,
    ),
    actionMeta: Object.assign(
      {
        open: { description: `Open / bring ${displayName} to the front`, params: [] },
        quit: { description: `Quit ${displayName}`, params: [] },
        is_running: { description: `Check whether ${displayName} is running`, params: [] },
      },
      em,
    ),
    description,
  };
}

Object.assign(EXPANDED_MAC_APPS, {
  // ── Browsers ──────────────────────────────────────────────────────────────
  Brave: _mkApp(
    "Brave Browser",
    "Control Brave Browser — open, navigate, read the active tab",
    {
      navigate: ({ url = "https://google.com" }) =>
        `tell application "Brave Browser" to activate\ndelay 1\ntell application "Brave Browser" to open location "${_q(url)}"`,
      get_url: () => `tell application "Brave Browser" to get URL of active tab of front window`,
      get_title: () => `tell application "Brave Browser" to get title of active tab of front window`,
      new_tab: ({ url = "https://google.com" }) =>
        `tell application "Brave Browser" to activate\ndelay 1\ntell application "Brave Browser" to open location "${_q(url)}"`,
    },
    {
      navigate: {
        description: "Open a URL in the front window",
        params: [{ name: "url", description: "Full URL e.g. https://example.com", optional: false }],
      },
      get_url: { description: "Get the active tab URL", params: [] },
      get_title: { description: "Get the active tab title", params: [] },
      new_tab: {
        description: "Open a URL in a new tab",
        params: [{ name: "url", description: "Full URL", optional: false }],
      },
    },
  ),
  Firefox: _mkApp(
    "Firefox",
    "Control Firefox — open, navigate",
    {
      navigate: ({ url = "https://google.com" }) =>
        `tell application "Firefox" to activate\ndelay 1\ntell application "Firefox" to open location "${_q(url)}"`,
    },
    {
      navigate: {
        description: "Open a URL in Firefox",
        params: [{ name: "url", description: "Full URL", optional: false }],
      },
    },
  ),

  // ── Communication ─────────────────────────────────────────────────────────
  Slack: _mkApp("Slack", "Control Slack — open and activate"),
  Discord: _mkApp("Discord", "Control Discord — open and activate"),
  "Microsoft Teams": _mkApp("Microsoft Teams", "Control Microsoft Teams — open and activate"),
  Telegram: _mkApp("Telegram", "Control Telegram — open and activate"),
  WhatsApp: _mkApp("WhatsApp", "Control WhatsApp — open and activate"),
  WeChat: _mkApp("WeChat", "Control WeChat — open and activate"),
  LINE: _mkApp("LINE", "Control LINE — open and activate"),
  Zoom: _mkApp(
    "zoom.us",
    "Control Zoom — open the app or start a meeting URL",
    {
      join: ({ url = "" }) => (url ? `open location "${_q(url)}"` : `tell application "zoom.us" to activate`),
    },
    {
      join: {
        description: "Join / start a Zoom meeting from a zoommtg:// or https://zoom.us/j/ URL",
        params: [{ name: "url", description: "Zoom meeting URL", optional: true }],
      },
    },
  ),

  // ── Productivity & dev ────────────────────────────────────────────────────
  Notion: _mkApp("Notion", "Control Notion — open and activate"),
  "Visual Studio Code": _mkApp(
    "Visual Studio Code",
    "Control VS Code — open a file or a folder in the editor",
    {
      open_file: ({ file = "" }) =>
        `do shell script "open -a \\"Visual Studio Code\\" " & quoted form of "${_q(file)}"`,
      open_folder: ({ folder = "" }) =>
        `do shell script "open -a \\"Visual Studio Code\\" " & quoted form of "${_q(folder)}"`,
    },
    {
      open_file: {
        description: "Open a file in VS Code",
        params: [{ name: "file", description: "Absolute file path", optional: false }],
      },
      open_folder: {
        description: "Open a folder as the VS Code workspace",
        params: [{ name: "folder", description: "Absolute folder path", optional: false }],
      },
    },
  ),
  LibreOffice: _mkApp(
    "LibreOffice",
    "Control LibreOffice — open documents (Writer / Calc / Impress)",
    {
      open_file: ({ file = "" }) => `do shell script "open -a \\"LibreOffice\\" " & quoted form of "${_q(file)}"`,
    },
    {
      open_file: {
        description: "Open an .odt/.ods/.odp/.docx/.xlsx/.pptx file in LibreOffice",
        params: [{ name: "file", description: "Absolute file path", optional: false }],
      },
    },
  ),
  "Microsoft OneNote": _mkApp(
    "Microsoft OneNote",
    "Control Microsoft OneNote — open, quit, open a notebook file",
    {
      open_file: ({ file = "" }) => `do shell script "open -a \\"Microsoft OneNote\\" " & quoted form of "${_q(file)}"`,
    },
    {
      open_file: {
        description: "Open a OneNote notebook file (.one/.onepkg) in Microsoft OneNote",
        params: [{ name: "file", description: "Absolute file path", optional: false }],
      },
    },
  ),
  ChatGPT: _mkApp("ChatGPT", "Control the ChatGPT desktop app — open and activate"),
  "Adobe Acrobat Reader": _mkApp(
    "Adobe Acrobat Reader",
    "Control Acrobat Reader — open and print PDFs",
    {
      open_pdf: ({ file = "" }) =>
        `do shell script "open -a \\"Adobe Acrobat Reader\\" " & quoted form of "${_q(file)}"`,
      print_pdf: ({ file = "" }) =>
        `do shell script "open -a \\"Adobe Acrobat Reader\\" " & quoted form of "${_q(file)}"\ndelay 2\ntell application "Adobe Acrobat Reader" to activate\ntell application "System Events" to keystroke "p" using command down`,
    },
    {
      open_pdf: {
        description: "Open a PDF file",
        params: [{ name: "file", description: "Absolute PDF path", optional: false }],
      },
      print_pdf: {
        description: "Open a PDF and trigger the print dialog (Cmd+P)",
        params: [{ name: "file", description: "Absolute PDF path", optional: false }],
      },
    },
  ),
  Dropbox: _mkApp("Dropbox", "Control Dropbox — open and activate"),
  Calculator: _mkApp("Calculator", "Control the macOS Calculator — open and quit"),
  Canva: _mkApp("Canva", "Control the Canva desktop app — open and activate"),
  CapCut: _mkApp("CapCut", "Control CapCut — open and activate"),
  Netflix: _mkApp("Netflix", "Control the Netflix app — open and activate"),
  TeamViewer: _mkApp("TeamViewer", "Control TeamViewer — open and activate"),
  AnyDesk: _mkApp("AnyDesk", "Control AnyDesk — open and activate"),

  // ── CAD / AEC (parity with the Windows map) ───────────────────────────────
  AutoCAD: _mkApp("AutoCAD", "Control AutoCAD — open and activate"),
  Revit: _mkApp("Revit", "Control Revit — open and activate"),
  Archicad: _mkApp("Archicad", "Control Archicad — open and activate"),
});

module.exports = { EXPANDED_MAC_APPS, _q };
