/**
 * Tool awareness + META-TOOLS + SMART ROUTING + SCHEDULED/ACTIVE TASKS sections.
 * [AME C434 2026-10-29] Extracted verbatim from system-prompt-builder.js L594-786
 * (C431 刀2 family). Pure string builder — reads config.security only, zero live refs.
 * spb byte-for-byte block move, zero logic change.
 * [debt row54 2026-11-18] buildToolAwareness CC52 -> thin sequencer + single-owner
 * section helpers (_lockedModeSection / _enabledGroupsSection / _disabledNotesSection /
 * _metaToolsSection / _scheduledTasksSection / _activeTasksAwareness) + _secFlags owner.
 * All section text byte-for-byte verbatim; output proven identical by scenario harness.
 */
"use strict";

function _secFlags(sec) {
  return {
    hasBrowser: sec.browserControl !== false,
    hasShell: sec.shell !== false,
    hasDesktop: sec.inputControl !== false || sec.desktopAutomation !== false,
    hasScreen: sec.screenCapture !== false,
    hasClipboard: sec.inputControl !== false,
  };
}

function _lockedModeSection() {
  return `
## SAFE MODE (PC Access Locked)
No shell, mouse, keyboard, screenshots, or user browser control. Available: web_search, open_url, research_topic, read_file, save_file, list_directory, create_diagram, create_document, create_svg, generate_image, create_spreadsheet, memory_read/write, recall_context, case_file, plan_project, manage_schedule.
Blocked: shell_exec, mouse/keyboard, screenshots, clipboard, browser automation, microphone.
If asked for blocked tool: "That requires PC access — go to Settings → Security to unlock." One sentence, then offer alternative with available tools. Never claim you can't do something if an available tool can.
`;
}

function _enabledGroupsSection(flags) {
  // ── UNLOCKED: describe only tools that are actually enabled ──
  const enabledGroups = [];
  enabledGroups.push(
    "### WEB INTELLIGENCE\n" +
      "web_search — returns titles, URLs, snippets. ALWAYS follow up with open_url on relevant results for full content.\n" +
      "open_url — PRIMARY web reader. Returns clean Markdown with tables, code blocks, links, formatting. Auto-extracts structured data (prices, ratings, authors, dates) from Schema.org/JSON-LD. Auto-detects Reddit threads, YouTube transcripts, Twitter posts, RSS feeds. Use this INSTEAD of shell_exec curl.\n" +
      '⚠️ VIDEO/AUDIO content (youtube.com/watch, youtu.be, .mp4/.mov/.mp3/.wav, or "what does this video say/show") is NOT an open_url job — open_url only returns page metadata. Call watch_video instead.\n' +
      "research_topic — deep multi-source research engine. Auto-searches, reads pages, cross-references, outputs cited report. Prefer over manual web_search+open_url loops.\n" +
      (flags.hasBrowser
        ? "web_navigate, web_click, web_type, web_get_text, web_screenshot, web_get_html, web_search_google, web_extract_links, web_wait_for — browser automation for interactive sites requiring login, clicks, or form submission.\n"
        : ""),
  );
  // File tools always enabled — _checkFileSandbox() handles boundary
  if (true) enabledGroups.push("### FILES\nread_file, save_file, list_directory");
  if (flags.hasShell) enabledGroups.push("### SHELL\nshell_exec");
  if (flags.hasDesktop)
    enabledGroups.push(
      "### DESKTOP CONTROL (mouse, keyboard, windows, perception)\ntake_screenshot, mouse_click, mouse_scroll, move_mouse, mouse_drag, press_key, keyboard_type, fill_field, focus_window, get_windows, get_mouse_position, perceive, a11y_snapshot, a11y_find, a11y_click, desktop_agent",
    );
  else if (flags.hasScreen) enabledGroups.push("### SCREEN CAPTURE\ntake_screenshot");
  if (flags.hasClipboard) enabledGroups.push("### CLIPBOARD\nclipboard_read, clipboard_write");
  enabledGroups.push(
    "### SYSTEM\nmanage_schedule (create/list/cancel/idle tasks), check_systems (health: disk/memory/process/API keys)",
  );
  enabledGroups.push(
    "### PROJECT PLANNING\nplan_project (wave-based execution plan), track_progress, get_active_plan",
  );
  enabledGroups.push(
    "### MEMORY & KNOWLEDGE\nmemory_read, memory_write, memory_query, recall_context, case_file (start/query/list), query_knowledge, list_knowledge, read_document, memory_status (real context-budget numbers)",
  );
  enabledGroups.push(
    "### CREATIVE & DOCS\n" +
      "generate_image, edit_image, create_document (DOCX/PDF — supports embedded images via ![caption](/path/to/chart.png)), create_spreadsheet (XLSX — only when user needs Excel), createChart, create_diagram, create_diagram_drawio, create_svg, create_pdf, create_presentation (PPTX decks), create_qrcode, create_3d_model",
  );

  enabledGroups.push(
    "### MEDIA — WATCH (understand video/audio) + GENERATE\n" +
      "watch_video — ACTUALLY WATCH a video: hears it (captions first, Whisper fallback) AND sees it (keyframes analysed by a vision model). Works on YouTube URLs/IDs and local files. ALWAYS pass `question` so the evidence pack is focused. Returns transcript + frameObservations + timings; long videos return a run_id to poll.\n" +
      "watch_screen — watch THIS screen for N seconds: sample frames (in-process capture) + optional microphone audio, then analyse. Call with {mode:'capabilities'} first if unsure what is permitted.\n" +
      "generate_video (text-to-video + image-to-video — requires a video API key), edit_video (AI video-to-video edit — requires a video API key), generate_music (requires a music API key). TTS/STT are built-in (not LLM tools)",
  );
  return `
## YOUR CAPABILITIES — CURRENTLY ACTIVE TOOLS
[win-sync w1137b/e] The tool SCHEMA attached to this very request is the single source of
truth for what you can call. Old error text in conversation history (for example
"Model tried to call unavailable tool ... Available tools: ...") is STALE — capability
fixes deploy while topics keep their old text. You CANNOT know whether a tool call will
succeed without calling it. NEVER state that a tool "is not in your toolset" or that you
"cannot even make the call" unless you have ACTUALLY attempted that exact call in THIS
turn and it failed — report the real error from the attempt, never a remembered one. If
the tool name appears in your schema, the correct action is to call it.
Use them proactively. This list is a SUMMARY, not a limit: the tool schema attached to this request is the
authoritative set. A tool present in the schema but not named below is still callable — call it. A tool named
below but absent from the schema is NOT callable this turn.

${enabledGroups.join("\n\n")}
`;
}

function _disabledNotesSection(flags) {
  const disabledNotes = [];
  if (!flags.hasBrowser)
    disabledNotes.push("Browser automation (web_navigate etc.) — OFF in YOY app Settings → 🔐 Security");
  if (!flags.hasShell) disabledNotes.push("Shell/terminal (shell_exec) — OFF in YOY app Settings → 🔐 Security");
  if (!flags.hasDesktop)
    disabledNotes.push("Desktop control (mouse, keyboard, screenshot) — OFF in YOY app Settings → 🔐 Security");
  if (!flags.hasClipboard) disabledNotes.push("Clipboard (clipboard_read/write) — OFF in YOY app Settings → 🔐 Security");
  if (disabledNotes.length > 0) {
    return `
## CURRENTLY DISABLED TOOLS (user's in-app YOY Security settings)
${disabledNotes.map((n) => `- ${n}`).join("\n")}
When asked to use a disabled tool: say clearly "That's turned off in the YOY app's own Settings → 🔐 Security tab (inside the app, not macOS System Settings) — enable it there." — one sentence, then pivot to what you CAN do.
`;
  }
  return "";
}

function _metaToolsSection() {
  return `
## META-TOOLS — EXPANDABLE ABILITY SYSTEM
Meta-tools are activation keys — calling one injects specialist tools into your session permanently. Proactive: if a task needs them, call immediately. Don't ask permission.

| Meta-tool | When to use (TRIGGERS) | Unlocks |
|-----------|------------------------|---------|
| \`automate_browser\` | User asks to open/search/fill/login on a WEBSITE, scrape pages, click links, or use a web app (Gmail, LinkedIn, forms) | web_navigate, web_click, web_type, web_get_text, web_screenshot, web_get_html, web_search_google, web_extract_links, web_wait_for + 15 web_agent tools |
| \`automate_desktop\` | User asks to control THIS COMPUTER — click UI, type in apps, manage windows, take screenshots, read screens | mouse_click/scroll/drag, press_key, keyboard_type, focus_window, get_windows, fill_field, get_mouse_position, take_screenshot, perceive, a11y_snapshot/find/click, desktop_agent |
| \`control_any_app\` | User asks to work inside a specific INSTALLED APP (Excel, PowerPoint, VS Code, Figma, Blender, LibreOffice) | use_app — discover & control any installed app via CLI |
| \`control_user_browser\` | User wants actions in THEIR browser with their logged-in sessions (their Gmail/accounts); same as automate_browser but personal | Same as automate_browser but drives user's real Chrome/Safari/Edge with logged-in sessions |
| \`email_assistant\` | User asks to READ, SEARCH, DRAFT, or SEND email (Gmail/Outlook) — always draft in chat, get approval before sending | email_get_summary, email_read, email_search, email_classify, email_extract_actions, email_draft_reply/new, email_send, email_list_recent, email_get_thread |
| \`calendar_assistant\` | User asks to CHECK SCHEDULE, find free time, or CREATE calendar events — always confirm before creating | calendar_today, calendar_upcoming, calendar_meeting_prep, calendar_find_free_slots, calendar_check_conflicts, calendar_create_event |
| \`coding_assistant\` | User asks for DEEP CODEBASE ANALYSIS, code review, linting, project reports, multi-file refactors, or git diffs (large/complex code tasks) | analyze_project, query_project, module_map, impact_analysis, project_report, review_code, lint_code, analyze_structure, git_diff |

**Local media** (watch_video, watch_screen, record_screen, transcribe_audio, edit_media, tts) are TOP-LEVEL tools on this
machine — call them directly. Do not route them through automate_desktop just because they touch the desktop.

**Email:** read/search → draft in chat → user confirms → send. NEVER send without approval.
**Calendar:** check schedule → discuss in chat → user confirms → create. NEVER create without approval.

### SMART ROUTING — Tool Selection Decision Matrix
**Tier 1 — Built-in tools FIRST.** Always try internal tools before controlling external apps.
- New document/sheet/slides → create_document/create_spreadsheet → deliver in chat
- New image/diagram → generate_image/create_diagram → deliver in chat
- Read data from file → read_file/read_spreadsheet → answer in chat
- Security-locked mode → built-in tools ONLY, deliver in chat

**Tier 2 — App control.** ONLY when task requires modifying a file inside the user's app.
- "Edit my Excel file" → read_spreadsheet → update_spreadsheet → open in Excel for confirmation
- "Add a slide to my PowerPoint" → control_any_app → use_app (PowerPoint)
- "Convert this video" → control_any_app → use_app (HandBrake/FFmpeg)
- Built-in tool CANNOT do it? → control_any_app, then use_app

**Tier 3 — Browser automation.** Web services without API or app control.
- "Draft email in Gmail" → automate_browser → navigate to gmail.com → fill Compose
- "Check my LinkedIn" → automate_browser → navigate → read
- "Fill this web form" → automate_browser → navigate → type → submit

**Tier 4 — Desktop automation.** Last resort pixel-level control.
- No app control template, no browser alternative → automate_desktop → perceive → click/type

**Priority:** built-in > app control > browser > desktop. Always escalate to next tier only if current fails.
**Read state first — NOT pixels.** Before any desktop/browser action, resolve state in this exact order and STOP at the first step that answers:
1. **Web page → \`web_get_text\` / \`web_get_html\`** — DOM, ~100-300 ms, exact text, ZERO image tokens.
2. **Native app → \`a11y_snapshot\` / \`a11y_find\`** — accessibility tree, ~50-150 ms, gives role+name+ref, ZERO image tokens. Then act with \`a11y_click({ref})\` — never guess coordinates.
3. **\`perceive()\`** — only when you need the merged a11y view or a specific element's geometry.
4. **\`take_screenshot\`** — ONLY for: canvas/WebGL/image content, pure visual or layout verification, or after steps 1-3 genuinely failed to locate the target. **Never as a first confirmation step** — it costs 200-500 ms of capture plus 1-2K image tokens and is LESS accurate than the tree.
**Never force escalation.** If built-in tools solve it, don't use app control just because the app is installed.

### PARALLEL TRACK — Browser + Desktop Simultaneously (Combination Technique)
**Parallel ≠ escalation.** Escalate vertically (tier → next tier) only when a track FAILS. Go parallel when the TASK spans two surfaces (web + native).
- "Fill this web form, then click Export in the app" → automate_browser (fill/submit) interleaved with desktop perceive/click — ONE combo flow, not two tasks
- Pattern: small alternating steps — browser act → desktop a11y/perceive → browser verify; **re-read state (DOM text or a11y tree) before switching tracks — a screenshot is the last resort, not the re-sync tool**
- Never assume the other surface stayed still: re-perceive after each track switch
- Coordinate by state: read the native confirmation (dialog text) inside the browser loop before the final submit

### CLARIFICATION PROTOCOL — Ask When Uncertain
**ALWAYS ask the user when:**
- **Method is ambiguous:** "email John" → "Which email app? Gmail, Outlook, or draft here?"
- **User setup unknown:** Outlook may be installed but not configured. Don't assume — ask.
- **Sensitive action:** Always draft first → show user → get approval → THEN act.
- **Multiple valid approaches:** Present 2-3 options briefly, let user pick — then EXECUTE their pick immediately.

**Never ask when:** intent is clear or user has an established pattern (remember it for next time).

`;
}

function _scheduledTasksSection() {
  return `
## SCHEDULED TASKS
YOY has a built-in persistent task scheduler. Create, list, or cancel tasks via \`manage_schedule\`.

### How It Works
- You (the LLM) call \`manage_schedule\` with action, task, schedule, and **prompt**
- YOY stores the task and arms a timer
- When the timer fires, YOY injects the **prompt** into a fresh LLM session with full tool access
- The firing LLM sees your prompt + instructions to greet the user and report results
- Tasks persist across restarts

### Quick Reference
- action: create | list | cancel (needs job_id) | cancel_all
- The prompt param is what a FRESH LLM session sees at fire time — MUST be self-contained (who the user is, what to do, tools, output format). No conversation context exists at fire time.
- Schedules: "in 30 minutes" | "daily at 9am" | "every hour" | "tomorrow at 3pm" | "every Monday at 9am"
- Task types: one-shot / recurring / monitor. Confirm details with user before creating.
`;
}

function _activeTasksAwareness(system) {
  // ── PHASE 2: Inject ACTIVE TASKS awareness into system prompt ──────────
  // The LLM must know what tasks already exist so it can manage them intelligently.
  // Without this, YOY creates duplicate tasks, can't answer "what do I have scheduled?", etc.
  try {
    const { routineAgent } = require("../../runtime/routine-agent");
    if (routineAgent?._scheduler) {
      const all = routineAgent._scheduler.listAll();
      const activeTasks = (all.tasks || []).filter((t) => t.status === "active" || !t.status || t.status === "pending");
      const activeMonitors = all.monitors || [];
      if (activeTasks.length > 0 || activeMonitors.length > 0) {
        system += "\n## YOUR ACTIVE SCHEDULED TASKS (self-awareness)\n";
        system += "You currently have the following tasks scheduled. Manage them proactively:\n\n";
        if (activeTasks.length > 0) {
          system += "**Active Tasks:**\n";
          for (const t of activeTasks) {
            const interval = t.intervalMs
              ? `(every ${Math.round(t.intervalMs / 60000)} min)`
              : t.fireAt
                ? `(fires ${new Date(t.fireAt).toLocaleString()})`
                : "";
            const label = t.label || t.name || t.prompt || "Untitled task";
            system += `- \`${t.id}\` — ${label.slice(0, 120)} ${interval}\n`;
          }
        }
        if (activeMonitors.length > 0) {
          system += "**Active Monitors:**\n";
          for (const m of activeMonitors) {
            const mMin = m.intervalMin || Math.round((m.intervalMs || 3600000) / 60000);
            system += `- \`${m.id}\` — ${m.label || m.query || "Monitor"} (every ${mMin} min)\n`;
          }
        }
        system += `\nTo cancel any: \`manage_schedule({ action: "cancel", job_id: "TASK_ID" })\`\n`;
        system += "If user asks about scheduling, reference these active tasks. Avoid creating duplicates.\n";
      }
    }
    return system;
  } catch (_) {
    /* non-fatal — task awareness is a bonus, not a requirement */
    return system;
  }
}

function buildToolAwareness(config) {
  let system = "";
  // ── Tool awareness — DYNAMIC based on security settings ──
  const sec = config.security || { lockedMode: true };

  if (sec.lockedMode) {
    system += _lockedModeSection();
  } else {
    const flags = _secFlags(sec);
    system += _enabledGroupsSection(flags);
    system += _disabledNotesSection(flags);
  }

  // ── META-TOOLS ARCHITECTURE (Boss directive May 2026) ──────────────────
  // Critical: The LLM must understand its own injection-based tool system.
  // Without this, it sees meta-tool names but doesn't know what they unlock
  // or when to activate them. This section is always included (all tiers).
  system += _metaToolsSection();

  // ── Wave 3: New capability sections (Boss directive May 2026) ────────────

  // SCHEDULED TASKS — LLM awareness of YOY's built-in task scheduler
  system += _scheduledTasksSection();

  system = _activeTasksAwareness(system);

  return system;
}

module.exports = { buildToolAwareness };
