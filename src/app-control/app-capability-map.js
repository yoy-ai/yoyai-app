"use strict";
/**
 * YOY App Capability Map — macOS AppleScript capability templates [AME C319]
 * ─────────────────────────────────────────────────────────────────────────────
 * Extracted VERBATIM from harness-generator.js (2026-10-25, AME C319).
 * Pure data module: appName -> { action -> AppleScript template }.
 * Self-contained deps: fs + os (used by file-path actions inside templates).
 * Merged state (EXPANDED_MAC_APPS Object.assign) is finalised at module load,
 * so consumers get the complete map through the single APP_CAPABILITY_MAP export.
 */
const fs = require("fs");
const os = require("os");

// ── Well-known app capabilities (expanded as we learn more) ──────────────────
// Format: appName → array of supported actions with their AppleScript or CLI
const { EXPANDED_MAC_APPS, _q } = require("./app-capability-expanded-family");

const APP_CAPABILITY_MAP = {
  // ── Browsers ───────────────────────────────────────────────────────────
  Safari: {
    method: "applescript",
    actions: {
      open: () => `tell application "Safari" to activate`,
      navigate: ({ url = "https://google.com" }) =>
        `tell application "Safari" to activate\ndelay 1\ntell application "Safari" to open location "${_q(url)}"`,
      get_url: () => `tell application "Safari" to get URL of current tab of front window`,
      get_title: () => `tell application "Safari" to get name of current tab of front window`,
      get_text: () =>
        `tell application "Safari" to do JavaScript "document.body.innerText" in current tab of front window`,
      execute_js: ({ js = "" }) =>
        `tell application "Safari" to do JavaScript "${_q(js)}" in current tab of front window`,
      new_tab: ({ url = "https://google.com" }) =>
        `tell application "Safari" to activate\ndelay 1\nset URL of front document to "${_q(url)}"`,
    },
    actionMeta: {
      open: { description: "Bring Safari to the foreground", params: [] },
      navigate: {
        description: "Open a URL in the current tab",
        params: [{ name: "url", description: 'Full URL to open e.g. "https://example.com"', optional: false }],
      },
      get_url: { description: "Get the URL of the currently active tab", params: [] },
      get_title: { description: "Get the page title of the currently active tab", params: [] },
      get_text: { description: "Get all visible text from the current page (document.body.innerText)", params: [] },
      execute_js: {
        description: "Run arbitrary JavaScript in the current tab and return the result",
        params: [{ name: "js", description: 'JavaScript code to execute e.g. "document.title"', optional: false }],
      },
      new_tab: {
        description: "Open a new tab and navigate to a URL",
        params: [{ name: "url", description: "URL to open in the new tab", optional: true }],
      },
    },
    description: "Control Safari — navigate, get page text, execute JS, open new tabs",
  },
  "Google Chrome": {
    method: "applescript",
    actions: {
      open: () => `tell application "Google Chrome" to activate`,
      navigate: ({ url = "https://google.com", windowId = 0 }) =>
        `tell application "Google Chrome"\n  activate\n  if ${windowId} > 0 then\n    set URL of active tab of window id ${windowId} to "${_q(url)}"\n  else\n    set URL of active tab of window 1 to "${_q(url)}"\n  end if\nend tell`,
      get_url: () => `tell application "Google Chrome" to get URL of active tab of front window`,
      get_title: () => `tell application "Google Chrome" to get title of active tab of front window`,
      get_text: () =>
        `tell application "Google Chrome" to execute active tab of front window javascript "document.body.innerText"`,
      execute_js: ({ js = "", windowId = 0 }) =>
        `tell application "Google Chrome"\n  if ${windowId} > 0 then\n    execute (active tab of window id ${windowId}) javascript "${_q(js)}"\n  else\n    execute (active tab of window 1) javascript "${_q(js)}"\n  end if\nend tell`,
      handle_modal: ({ action = "read", match = "" }) =>
        `tell application "Google Chrome"
  activate
  tell active tab of front window to execute javascript "(() => { const m = document.querySelector('[role=\\\"dialog\\\"][aria-modal=\\\"true\\\"], dialog[open], .modal.show'); if (!m) return 'NO_MODAL'; const acts = Array.from(m.querySelectorAll('button, a, [role=button]')).slice(0,8).map(b => ((b.innerText||b.getAttribute('aria-label')||'')+'').trim().slice(0,60)).filter(Boolean); if (!acts.length) return 'MODAL_NO_BUTTONS: ' + ((m.innerText||'')+'').replace(/\\s+/g,' ').slice(0,120); return 'MODAL: ' + ((m.innerText||'')+'').replace(/\\s+/g,' ').slice(0,120) + ' | BUTTONS: ' + acts.join(' ; '); })()"
end tell`,
      tab_list: () =>
        `tell application "Google Chrome"\n  set out to ""\n  set wi to 0\n  repeat with w in windows\n    set wi to wi + 1\n    set wid to (id of w)\n    set ti to 0\n    repeat with t in tabs of w\n      set ti to ti + 1\n      set out to out & wi & ":" & ti & " | wid:" & wid & " | " & (title of t) & " | " & (URL of t) & linefeed\n    end repeat\n  end repeat\n  return out\nend tell`,
      tab_switch: ({ index = 1, windowId = 0 }) =>
        `tell application "Google Chrome"\n  if ${windowId} > 0 then\n    set active tab index of window id ${windowId} to ${index}\n    return (URL of active tab of window id ${windowId})\n  else\n    set active tab index of window 1 to ${index}\n    return (URL of active tab of window 1)\n  end if\nend tell`,
      new_tab: ({ url = "https://google.com", windowId = 0 }) =>
        `tell application "Google Chrome"\n  if ${windowId} > 0 then\n    make new tab at end of tabs of window id ${windowId} with properties {URL:"${_q(url)}"}\n    set active tab index of window id ${windowId} to (count of tabs of window id ${windowId})\n  else\n    make new tab at end of tabs of window 1 with properties {URL:"${_q(url)}"}\n    set active tab index of window 1 to (count of tabs of window 1)\n  end if\n  return "${_q(url)}"\nend tell`,
      profile_list: () =>
        `do shell script "python3 -c 'import json,os;d=json.load(open(os.path.expanduser(\\"~/Library/Application Support/Google/Chrome/Local State\\")));c=d.get(\\"profile\\",{}).get(\\"info_cache\\",{});print(chr(10).join(k+\\" | \\"+v.get(\\"name\\",\\"\\")+\\" | \\"+v.get(\\"user_name\\",\\"\\")+\\" | \\"+v.get(\\"gaia_given_name\\",\\"\\") for k,v in sorted(c.items())))'"`,
      open_profile: ({ profile = "Default", url = "https://google.com" }) =>
        `do shell script "open -na 'Google Chrome' --args --profile-directory='${_q(profile)}' ${_q(url)}"`,
    },
    actionMeta: {
      open: { description: "Bring Google Chrome to the foreground", params: [] },
      navigate: {
        description:
          "Open a URL in the active tab (pass windowId from tab_list to target a specific window instead of the front one)",
        params: [
          { name: "url", description: "Full URL to open", optional: false },
          {
            name: "windowId",
            description: "Chrome window id from tab_list (wid:) — targets that window; omit/0 for the front window",
            optional: true,
          },
        ],
      },
      get_url: { description: "Get the URL of the active tab", params: [] },
      get_title: { description: "Get the page title of the active tab", params: [] },
      get_text: { description: "Get all visible text from the current page", params: [] },
      execute_js: {
        description:
          "Execute JavaScript in the active tab and return the result (pass windowId from tab_list to target a specific window)",
        params: [
          { name: "js", description: "JavaScript to execute", optional: false },
          {
            name: "windowId",
            description: "Chrome window id from tab_list (wid:) — targets that window; omit/0 for the front window",
            optional: true,
          },
        ],
      },
      handle_modal: {
        description:
          "Detect and dismiss a blocking popup/modal (cookie banner, confirm dialog). action=read lists the modal text + its buttons; action=click dismisses via the matched button. ALWAYS use this when a modal blocks the page — never blind-retry clicks.",
        params: [
          { name: "action", description: "read (inspect modal) or click (dismiss it)", optional: true },
          {
            name: "match",
            description: "exact button text to click when action=click (from the read result)",
            optional: true,
          },
        ],
      },
      tab_list: {
        description:
          "List ALL open tabs across every window (window:tab index, window id, title, URL) — ALWAYS call this before navigating so you reuse an existing tab instead of opening a duplicate; wid: values target specific windows",
        params: [],
      },
      tab_switch: {
        description:
          "Switch the active tab to an existing tab by its 1-based index (from tab_list) — do NOT open a new tab for a page that is already open. Pass windowId (wid: from tab_list) to switch inside a specific window",
        params: [
          { name: "index", description: "1-based tab index within the target window, from tab_list", optional: false },
          {
            name: "windowId",
            description: "Chrome window id from tab_list (wid:) — targets that window; omit/0 for the front window",
            optional: true,
          },
        ],
      },
      new_tab: {
        description:
          "Open a NEW tab and navigate to a URL (use only when the page is not already open; pass windowId to create it in a specific window)",
        params: [
          { name: "url", description: "URL to open in the new tab", optional: true },
          {
            name: "windowId",
            description:
              "Chrome window id from tab_list (wid:) — creates the tab in that window; omit/0 for the front window",
            optional: true,
          },
        ],
      },
      profile_list: {
        description:
          "List every Chrome profile (directory | profile name | account email) read from the browser Local State — call this FIRST when a task needs a specific login, then open_profile with the matching directory",
        params: [],
      },
      open_profile: {
        description:
          "Launch a NEW Chrome window under a specific profile (login identity) — e.g. profile='Profile 2'. Use profile_list first to map account emails to profile directories",
        params: [
          {
            name: "profile",
            description: "Chrome profile directory from profile_list, e.g. 'Default' or 'Profile 2'",
            optional: false,
          },
          { name: "url", description: "URL to open in the new window", optional: true },
        ],
      },
    },
    description:
      "Control Google Chrome — tab_list, tab_switch, navigate (reuses active tab), get_text, execute_js, new_tab, handle_modal (dismiss blocking popups)",
  },
  "Microsoft Edge": {
    method: "applescript",
    actions: {
      open: () => `tell application "Microsoft Edge" to activate`,
      navigate: ({ url = "https://google.com" }) =>
        `tell application "Microsoft Edge"\n  activate\n  set URL of active tab of front window to "${_q(url)}"\nend tell`,
      get_url: () => `tell application "Microsoft Edge" to get URL of active tab of front window`,
      get_text: () =>
        `tell application "Microsoft Edge" to execute active tab of front window javascript "document.body.innerText"`,
      execute_js: ({ js = "" }) =>
        `tell application "Microsoft Edge" to execute active tab of front window javascript "${_q(js)}"`,
    },
    actionMeta: {
      open: { description: "Bring Microsoft Edge to the foreground", params: [] },
      navigate: {
        description: "Open a URL in a new tab",
        params: [{ name: "url", description: "Full URL to open", optional: false }],
      },
      get_url: { description: "Get the URL of the active tab", params: [] },
      get_text: { description: "Get all visible text from the current page", params: [] },
      execute_js: {
        description: "Execute JavaScript in the active tab",
        params: [{ name: "js", description: "JavaScript to execute", optional: false }],
      },
    },
    description: "Control Microsoft Edge — navigate, get page text, execute JS",
  },
  // ── Productivity ───────────────────────────────────────────────────────
  Notes: {
    method: "applescript",
    actions: {
      open: () => `tell application "Notes" to activate`,
      create_note: ({ title = "New Note", body = "" }) =>
        `tell application "Notes"\n  activate\n  make new note at folder "Notes" with properties {name:"${_q(title)}", body:"${_q(body)}"}\nend tell`,
      list_notes: () => `tell application "Notes" to get name of every note of folder "Notes"`,
      get_note: ({ title = "" }) => `tell application "Notes" to get body of note "${_q(title)}"`,
      search: ({ query = "" }) =>
        `tell application "Notes"\n  activate\n  show search results for "${_q(query)}"\nend tell`,
    },
    actionMeta: {
      open: { description: "Open the Notes app", params: [] },
      create_note: {
        description: "Create a new note with a title and optional body text",
        params: [
          { name: "title", description: "Note title", optional: true },
          { name: "body", description: "Note body text", optional: true },
        ],
      },
      list_notes: { description: "Return a list of all note titles in the default Notes folder", params: [] },
      get_note: {
        description: "Get the full body text of a note by its title",
        params: [{ name: "title", description: "Exact title of the note to retrieve", optional: false }],
      },
      search: {
        description: "Open Notes and show search results for a query",
        params: [{ name: "query", description: "Search term", optional: false }],
      },
    },
    description: "Create, read, and search notes in macOS Notes",
  },
  Calendar: {
    method: "applescript",
    actions: {
      open: () => `tell application "Calendar" to activate`,
      create_event: ({ title = "New Event", duration = 60 }) =>
        `tell application "Calendar"\n  activate\n  tell calendar "Home"\n    make new event with properties {summary:"${_q(title)}", start date:current date, duration:${duration * 60}}\n  end tell\nend tell`,
      list_today: () =>
        `tell application "Calendar" to get summary of (every event of calendar "Home" whose start date ≥ (current date) and start date ≤ ((current date) + 1 * days))`,
      list_events: () => `tell application "Calendar" to get summary of every event of calendar "Home"`,
    },
    actionMeta: {
      open: { description: "Open the Calendar app", params: [] },
      create_event: {
        description: "Create a new calendar event starting now",
        params: [
          { name: "title", description: "Event title/summary", optional: true },
          { name: "duration", description: "Duration in minutes (default 60)", optional: true },
        ],
      },
      list_today: { description: "List all events scheduled for today", params: [] },
      list_events: { description: "List all events in the Home calendar", params: [] },
    },
    description: "Create and list events in macOS Calendar",
  },
  Mail: {
    method: "applescript",
    actions: {
      open: () => `tell application "Mail" to activate`,
      compose: ({ to = "", subject = "", body = "" }) =>
        `tell application "Mail"\n  activate\n  set m to make new outgoing message with properties {subject:"${_q(subject)}", content:"${_q(body)}"}\n  tell m\n    make new to recipient with properties {address:"${_q(to)}"}\n  end tell\n  open m\nend tell`,
      get_inbox: () => `tell application "Mail" to get subject of messages of inbox`,
      unread_count: () => `tell application "Mail" to get unread count of inbox`,
    },
    actionMeta: {
      open: { description: "Open the Mail app", params: [] },
      compose: {
        description:
          "Open a new compose window pre-filled with recipient, subject, and body. Does NOT send — user reviews and sends manually.",
        params: [
          { name: "to", description: "Recipient email address", optional: false },
          { name: "subject", description: "Email subject line", optional: true },
          { name: "body", description: "Email body text", optional: true },
        ],
      },
      get_inbox: { description: "Return a list of subject lines from the inbox", params: [] },
      unread_count: { description: "Return the number of unread messages in the inbox", params: [] },
    },
    description: "Compose emails and check inbox in macOS Mail",
  },
  Messages: {
    method: "applescript",
    actions: {
      open: () => `tell application "Messages" to activate`,
      send: ({ to = "", body = "" }) =>
        `tell application "Messages"\n  send "${_q(body)}" to buddy "${_q(to)}" of (service 1)\nend tell`,
    },
    actionMeta: {
      open: { description: "Open the Messages app", params: [] },
      send: {
        description: "Send an iMessage or SMS to a contact. Requires the contact to be in Messages.",
        params: [
          { name: "to", description: "Recipient phone number or Apple ID email", optional: false },
          { name: "body", description: "Message text to send", optional: false },
        ],
      },
    },
    description: "Send iMessages via macOS Messages",
  },
  Reminders: {
    method: "applescript",
    actions: {
      open: () => `tell application "Reminders" to activate`,
      create_reminder: ({ name = "New Reminder" }) =>
        `tell application "Reminders"\n  tell default list\n    make new reminder with properties {name:"${_q(name)}"}\n  end tell\nend tell`,
      list_reminders: () => `tell application "Reminders" to get name of every reminder of default list`,
    },
    actionMeta: {
      open: { description: "Open the Reminders app", params: [] },
      create_reminder: {
        description: "Create a new reminder in the default list",
        params: [{ name: "name", description: 'Reminder text e.g. "Call client at 3pm"', optional: false }],
      },
      list_reminders: { description: "Return a list of all reminder titles in the default list", params: [] },
    },
    description: "Create and list reminders in macOS Reminders",
  },
  TextEdit: {
    method: "applescript",
    actions: {
      open: () => `tell application "TextEdit" to activate`,
      create_document: ({ content = "", filename = "" }) => {
        const p = filename ? filename.replace(/^~/, os.homedir()) : null;
        if (p) {
          try {
            fs.writeFileSync(p, content, "utf8");
          } catch (_) {
            if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
          }
          return `tell application "TextEdit"\n  activate\n  open POSIX file "${p}"\nend tell`;
        }
        return `tell application "TextEdit"\n  activate\n  set d to make new document\n  set text of d to "${_q(content)}"\nend tell`;
      },
      get_text: () => `tell application "TextEdit" to get text of document 1`,
    },
    actionMeta: {
      open: { description: "Open the TextEdit app", params: [] },
      create_document: {
        description: "Create a new text document. If filename is provided, saves to that path and opens it.",
        params: [
          { name: "content", description: "Initial text content for the document", optional: true },
          { name: "filename", description: 'File path to save e.g. "~/Desktop/notes.txt"', optional: true },
        ],
      },
      get_text: { description: "Get all text from the frontmost open document", params: [] },
    },
    description: "Create and edit plain text documents in TextEdit",
  },
  // ── System ────────────────────────────────────────────────────────────
  Finder: {
    method: "applescript",
    actions: {
      open: () => `tell application "Finder"
  if (count windows) > 0 then activate
end tell`,
      open_folder: ({ path: p = "~" }) =>
        `tell application "Finder"\n  activate\n  open POSIX file "${(p || "~").replace(/^~/, os.homedir())}"\nend tell`,
      reveal_file: ({ path: p = "" }) =>
        `tell application "Finder" to reveal POSIX file "${(p || "").replace(/^~/, os.homedir())}"`,
      list_desktop: () => `tell application "Finder" to get name of every item of desktop`,
      empty_trash: () => `tell application "Finder" to empty trash`,
    },
    actionMeta: {
      open: { description: "Bring Finder to the foreground", params: [] },
      open_folder: {
        description: "Open a folder in a Finder window",
        params: [
          {
            name: "path",
            description: 'Folder path to open e.g. "~/Documents" or "/Users/me/Projects"',
            optional: false,
          },
        ],
      },
      reveal_file: {
        description: "Select and reveal a specific file in Finder",
        params: [{ name: "path", description: "Full path to the file to reveal", optional: false }],
      },
      list_desktop: { description: "Return a list of all file/folder names on the Desktop", params: [] },
      empty_trash: { description: "Empty the Trash (permanently deletes items)", params: [] },
    },
    description: "Control Finder — open folders, reveal files, list desktop, empty trash",
  },
  Terminal: {
    method: "applescript",
    actions: {
      open: () => `tell application "Terminal" to activate`, // yoy-terminal-ui-ok: user-requested app control
      run: ({ command = "echo hello" }) =>
        `tell application "Terminal"\n  activate\n  do script "${_q(command)}"\nend tell`, // yoy-terminal-ui-ok: user-requested app control
    },
    actionMeta: {
      open: { description: "Open the Terminal app", params: [] },
      run: {
        description: "Open a new Terminal window and run a shell command",
        params: [{ name: "command", description: 'Shell command to execute e.g. "ls -la ~/Desktop"', optional: false }],
      },
    },
    description: "Open Terminal and run shell commands",
  },
  // ── Media ─────────────────────────────────────────────────────────────
  Music: {
    method: "applescript",
    actions: {
      play: () => `tell application "Music" to play`,
      pause: () => `tell application "Music" to pause`,
      next: () => `tell application "Music" to next track`,
      previous: () => `tell application "Music" to previous track`,
      get_track: () => `tell application "Music" to get {name, artist, album} of current track`,
      set_volume: ({ level = 50 }) => `tell application "Music" to set sound volume to ${level}`,
    },
    actionMeta: {
      play: { description: "Resume or start playback", params: [] },
      pause: { description: "Pause the current track", params: [] },
      next: { description: "Skip to the next track", params: [] },
      previous: { description: "Go back to the previous track", params: [] },
      get_track: { description: "Return the name, artist, and album of the currently playing track", params: [] },
      set_volume: {
        description: "Set the playback volume (0–100)",
        params: [{ name: "level", description: "Volume level 0–100", optional: false }],
      },
    },
    description: "Control Apple Music playback",
  },
  Spotify: {
    method: "applescript",
    actions: {
      open: () => `tell application "Spotify" to activate`,
      play: () => `tell application "Spotify" to play`,
      pause: () => `tell application "Spotify" to pause`,
      next: () => `tell application "Spotify" to next track`,
      previous: () => `tell application "Spotify" to previous track`,
      get_track: () => `tell application "Spotify" to get {name, artist, album} of current track`,
    },
    actionMeta: {
      open: { description: "Open the Spotify app", params: [] },
      play: { description: "Resume or start playback", params: [] },
      pause: { description: "Pause the current track", params: [] },
      next: { description: "Skip to the next track", params: [] },
      previous: { description: "Go back to the previous track", params: [] },
      get_track: { description: "Return the name, artist, and album of the currently playing track", params: [] },
    },
    description: "Control Spotify playback",
  },
  // ── Apple Office ───────────────────────────────────────────────────────
  Keynote: {
    method: "applescript",
    actions: {
      open: () => `tell application "Keynote" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Keynote"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
      play: () => `tell application "Keynote" to start the front document`,
      stop: () => `tell application "Keynote" to stop the front document`,
      export_pdf: ({ path: p = "~/Desktop/presentation.pdf" }) =>
        `tell application "Keynote"\n  export front document to POSIX file "${(p || "").replace(/^~/, os.homedir())}" as PDF\nend tell`,
    },
    actionMeta: {
      open: { description: "Open the Keynote app", params: [] },
      open_file: {
        description: "Open a specific Keynote presentation file",
        params: [{ name: "path", description: 'Path to the .key file e.g. "~/Desktop/slides.key"', optional: false }],
      },
      play: { description: "Start the slideshow for the frontmost presentation", params: [] },
      stop: { description: "Stop the currently playing slideshow", params: [] },
      export_pdf: {
        description: "Export the frontmost presentation to a PDF file",
        params: [{ name: "path", description: 'Output PDF path e.g. "~/Desktop/presentation.pdf"', optional: true }],
      },
    },
    description: "Control Apple Keynote — open, present, export to PDF",
  },
  Pages: {
    method: "applescript",
    actions: {
      open: () => `tell application "Pages" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Pages"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
      export_pdf: ({ path: p = "~/Desktop/document.pdf" }) =>
        `tell application "Pages"\n  export front document to POSIX file "${(p || "").replace(/^~/, os.homedir())}" as PDF\nend tell`,
    },
    actionMeta: {
      open: { description: "Open the Pages app", params: [] },
      open_file: {
        description: "Open a specific Pages document",
        params: [{ name: "path", description: "Path to the .pages file", optional: false }],
      },
      export_pdf: {
        description: "Export the frontmost Pages document to PDF",
        params: [{ name: "path", description: 'Output PDF path e.g. "~/Desktop/document.pdf"', optional: true }],
      },
    },
    description: "Control Apple Pages documents — open and export",
  },
  Numbers: {
    method: "applescript",
    actions: {
      open: () => `tell application "Numbers" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Numbers"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
    },
    actionMeta: {
      open: { description: "Open the Numbers app", params: [] },
      open_file: {
        description: "Open a specific Numbers spreadsheet",
        params: [{ name: "path", description: "Path to the .numbers file", optional: false }],
      },
    },
    description: "Control Apple Numbers spreadsheets",
  },

  // ── Microsoft Office for Mac (AppleScript) ──────────────────────────────
  "Microsoft Word": {
    method: "applescript",
    actions: {
      open: () => `tell application "Microsoft Word" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Microsoft Word"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
      new_doc: () => `tell application "Microsoft Word"\n  activate\n  make new document\nend tell`,
      get_text: () => `tell application "Microsoft Word" to get text of active document`,
      append_text: ({ text = "" }) =>
        `tell application "Microsoft Word" to insert text "${_q(text)}" at end of text of active document`,
      save: () => `tell application "Microsoft Word" to save active document`,
      save_as: ({ path: p = "" }) =>
        `tell application "Microsoft Word" to save as active document file name "${(p || "").replace(/^~/, os.homedir())}"`,
      export_pdf: ({ path: p = "" }) =>
        `tell application "Microsoft Word" to save active document as "${(p || "").replace(/^~/, os.homedir())}" file format format PDF`,
      close: () => `tell application "Microsoft Word" to close active document saving no`,
      word_count: () => `tell application "Microsoft Word" to get number of words in text of active document`,
    },
    actionMeta: {
      open: { description: "Open Microsoft Word", params: [] },
      open_file: {
        description: "Open a Word document",
        params: [{ name: "path", description: "Path to .docx file", optional: false }],
      },
      new_doc: { description: "Create a new blank document", params: [] },
      get_text: { description: "Read all text from the active document", params: [] },
      append_text: {
        description: "Add text to the end of the document",
        params: [{ name: "text", description: "Text to append", optional: false }],
      },
      save: { description: "Save the current document", params: [] },
      save_as: {
        description: "Save as new file",
        params: [{ name: "path", description: "Output file path", optional: false }],
      },
      export_pdf: {
        description: "Export document as PDF",
        params: [{ name: "path", description: "Output PDF path", optional: false }],
      },
      close: { description: "Close the active document", params: [] },
      word_count: { description: "Get word count of document", params: [] },
    },
    description: "Control Microsoft Word for Mac",
  },

  "Microsoft Excel": {
    method: "applescript",
    actions: {
      open: () => `tell application "Microsoft Excel" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Microsoft Excel"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
      new_workbook: () => `tell application "Microsoft Excel"\n  activate\n  make new workbook\nend tell`,
      get_cell: ({ sheet = "Sheet1", cell = "A1" }) =>
        `tell application "Microsoft Excel" to get value of range "${cell}" of sheet "${sheet}" of active workbook`,
      set_cell: ({ sheet = "Sheet1", cell = "A1", value = "" }) =>
        `tell application "Microsoft Excel" to set value of range "${cell}" of sheet "${sheet}" of active workbook to "${_q(value)}"`,
      get_used_range: ({ sheet = "Sheet1" }) =>
        `tell application "Microsoft Excel" to get value of used range of sheet "${sheet}" of active workbook`,
      add_sheet: ({ name = "Sheet" }) =>
        `tell application "Microsoft Excel" to make new sheet at end of active workbook with properties {name:"${_q(name)}"}`,
      save: () => `tell application "Microsoft Excel" to save active workbook`,
      save_as: ({ path: p = "" }) =>
        `tell application "Microsoft Excel" to save active workbook filename "${(p || "").replace(/^~/, os.homedir())}"`,
      export_pdf: ({ path: p = "" }) =>
        `tell application "Microsoft Excel" to save active workbook as "${(p || "").replace(/^~/, os.homedir())}" file format format PDF`,
      close: () => `tell application "Microsoft Excel" to close active workbook saving no`,
      get_sheet_names: () => `tell application "Microsoft Excel" to get name of every sheet of active workbook`,
    },
    actionMeta: {
      open: { description: "Open Microsoft Excel", params: [] },
      open_file: {
        description: "Open a spreadsheet",
        params: [{ name: "path", description: "Path to .xlsx file", optional: false }],
      },
      new_workbook: { description: "Create a new workbook", params: [] },
      get_cell: {
        description: "Read a cell value",
        params: [
          { name: "sheet", description: "Sheet name", optional: true },
          { name: "cell", description: "Cell ref e.g. A1", optional: false },
        ],
      },
      set_cell: {
        description: "Write a cell value",
        params: [
          { name: "sheet", description: "Sheet name", optional: true },
          { name: "cell", description: "Cell ref e.g. B2", optional: false },
          { name: "value", description: "Value to write", optional: false },
        ],
      },
      get_used_range: {
        description: "Read all data in a sheet",
        params: [{ name: "sheet", description: "Sheet name", optional: true }],
      },
      add_sheet: {
        description: "Add a new sheet",
        params: [{ name: "name", description: "Sheet name", optional: true }],
      },
      save: { description: "Save the current workbook", params: [] },
      save_as: {
        description: "Save as new file",
        params: [{ name: "path", description: "Output path", optional: false }],
      },
      export_pdf: {
        description: "Export as PDF",
        params: [{ name: "path", description: "Output PDF path", optional: false }],
      },
      close: { description: "Close the active workbook", params: [] },
      get_sheet_names: { description: "List all sheet names", params: [] },
    },
    description: "Control Microsoft Excel for Mac",
  },

  "Microsoft PowerPoint": {
    method: "applescript",
    actions: {
      open: () => `tell application "Microsoft PowerPoint" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Microsoft PowerPoint"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
      new_deck: () => `tell application "Microsoft PowerPoint"\n  activate\n  make new presentation\nend tell`,
      add_slide: () => `tell application "Microsoft PowerPoint" to make new slide at end of active presentation`,
      get_slide_count: () => `tell application "Microsoft PowerPoint" to get number of slides of active presentation`,
      save: () => `tell application "Microsoft PowerPoint" to save active presentation`,
      save_as: ({ path: p = "" }) =>
        `tell application "Microsoft PowerPoint" to save active presentation in "${(p || "").replace(/^~/, os.homedir())}"`,
      export_pdf: ({ path: p = "" }) =>
        `tell application "Microsoft PowerPoint" to save active presentation as "${(p || "").replace(/^~/, os.homedir())}" as save as PDF`,
      close: () => `tell application "Microsoft PowerPoint" to close active presentation saving no`,
      start_slideshow: () => `tell application "Microsoft PowerPoint" to run slide show of active presentation`,
    },
    actionMeta: {
      open: { description: "Open PowerPoint", params: [] },
      open_file: {
        description: "Open a presentation",
        params: [{ name: "path", description: "Path to .pptx", optional: false }],
      },
      new_deck: { description: "Create a new presentation", params: [] },
      add_slide: { description: "Add a blank slide", params: [] },
      get_slide_count: { description: "Get number of slides", params: [] },
      save: { description: "Save presentation", params: [] },
      save_as: {
        description: "Save as new file",
        params: [{ name: "path", description: "Output path", optional: false }],
      },
      export_pdf: {
        description: "Export as PDF",
        params: [{ name: "path", description: "Output PDF path", optional: false }],
      },
      close: { description: "Close presentation", params: [] },
      start_slideshow: { description: "Start slideshow", params: [] },
    },
    description: "Control Microsoft PowerPoint for Mac",
  },

  "Microsoft Outlook": {
    method: "applescript",
    actions: {
      open: () => `tell application "Microsoft Outlook" to activate`,
      new_email: ({ to = "", subject = "", body = "" }) =>
        `tell application "Microsoft Outlook"\n  set newMsg to make new outgoing message with properties {subject:"${_q(subject)}"}\n  make new recipient at newMsg with properties {email address:{address:"${_q(to)}"}}\n  set content of newMsg to "${_q(body)}"\n  set visible of newMsg to true\nend tell`,
      get_inbox_count: () => `tell application "Microsoft Outlook" to get count of messages of inbox`,
      get_unread_count: () =>
        `tell application "Microsoft Outlook" to get count of (messages of inbox whose is read is false)`,
      get_recent_emails: ({ count = 5 }) =>
        `tell application "Microsoft Outlook"\n  set msgList to ""\n  repeat with i from 1 to ${count}\n    set msgList to msgList and "FROM: " and sender of message i of inbox and " | SUBJECT: " and subject of message i of inbox and linefeed\n  end repeat\n  return msgList\nend tell`,
      send_email: ({ to = "", subject = "", body = "" }) =>
        `tell application "Microsoft Outlook"\n  set newMsg to make new outgoing message with properties {subject:"${_q(subject)}"}\n  make new recipient at newMsg with properties {email address:{address:"${_q(to)}"}}\n  set content of newMsg to "${_q(body)}"\n  send newMsg\nend tell`,
      create_event: ({ subject = "", start_date = "", end_date = "" }) =>
        `tell application "Microsoft Outlook" to make new calendar event with properties {subject:"${_q(subject)}", start time:date "${_q(start_date)}", end time:date "${_q(end_date)}"}`,
    },
    actionMeta: {
      open: { description: "Open Outlook", params: [] },
      new_email: {
        description: "Create a draft email (visible, not sent)",
        params: [
          { name: "to", description: "Recipient email", optional: false },
          { name: "subject", description: "Email subject", optional: true },
          { name: "body", description: "Email body text", optional: true },
        ],
      },
      get_inbox_count: { description: "Get total inbox count", params: [] },
      get_unread_count: { description: "Get unread count", params: [] },
      get_recent_emails: {
        description: "Read recent emails",
        params: [{ name: "count", description: "Number (default 5)", optional: true }],
      },
      send_email: {
        description: "Send email immediately (requires user approval)",
        params: [
          { name: "to", description: "Recipient", optional: false },
          { name: "subject", description: "Subject", optional: false },
          { name: "body", description: "Body", optional: false },
        ],
      },
      create_event: {
        description: "Create calendar event",
        params: [
          { name: "subject", description: "Event title", optional: false },
          { name: "start_date", description: "Start time", optional: false },
          { name: "end_date", description: "End time", optional: false },
        ],
      },
    },
    description: "Control Microsoft Outlook for Mac - email and calendar",
  },

  // ── Other Popular Mac Apps ──────────────────────────────────────────────
  Preview: {
    method: "applescript",
    actions: {
      open: () => `tell application "Preview" to activate`,
      open_file: ({ path: p = "" }) =>
        `tell application "Preview"\n  activate\n  open POSIX file "${(p || "").replace(/^~/, os.homedir())}"\nend tell`,
    },
    actionMeta: {
      open: { description: "Open Preview app", params: [] },
      open_file: {
        description: "Open a file in Preview",
        params: [{ name: "path", description: "File path", optional: false }],
      },
    },
    description: "Open files in Preview for viewing",
  },

  VLC: {
    method: "applescript",
    actions: {
      open: () => `tell application "VLC" to activate`,
      open_file: ({ path: p = "" }) => `tell application "VLC" to open file "${(p || "").replace(/^~/, os.homedir())}"`,
      play_pause: () => `tell application "VLC" to play`,
      stop: () => `tell application "VLC" to stop`,
      next: () => `tell application "VLC" to next`,
      previous: () => `tell application "VLC" to previous`,
      set_volume: ({ level = 100 }) => `tell application "VLC" to set volume to ${level}`,
      fullscreen: () => `tell application "VLC" to fullscreen`,
    },
    actionMeta: {
      open: { description: "Open VLC media player", params: [] },
      open_file: {
        description: "Open a media file",
        params: [{ name: "path", description: "File path", optional: false }],
      },
      play_pause: { description: "Toggle play/pause", params: [] },
      stop: { description: "Stop playback", params: [] },
      next: { description: "Skip to next track", params: [] },
      previous: { description: "Go to previous track", params: [] },
      set_volume: {
        description: "Set volume level",
        params: [{ name: "level", description: "Volume 0-200", optional: true }],
      },
      fullscreen: { description: "Toggle fullscreen", params: [] },
    },
    description: "Control VLC media player",
  },
};

// Merge expanded apps into APP_CAPABILITY_MAP
Object.assign(APP_CAPABILITY_MAP, EXPANDED_MAC_APPS);

module.exports = { APP_CAPABILITY_MAP, EXPANDED_MAC_APPS };
