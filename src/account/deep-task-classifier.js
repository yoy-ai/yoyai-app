/**
 * YOY Developer: Deep Task Classifier
 *
 * Single source of truth for the one question that drives the whole pricing
 * model: "is this action YOY *talking* (free) or YOY *acting on the user's
 * machine / accounts / files* (billable Deep Task)?"
 *
 * Product rule (Launch Bible v2.0):
 *   Free forever  -> reading, searching, analysing, writing new content,
 *                    generating documents/charts/images, memory.
 *   Deep Task     -> controlling the desktop, driving a browser, running
 *                    shell commands, sending email, creating calendar
 *                    events, or MODIFYING an existing user file.
 *
 * Design notes:
 *  - Pure functions, no I/O, no Electron. Safe to import from main, renderer
 *    (via IPC) and unit tests.
 *  - Unknown tools resolve to FREE on purpose. Charging a user for an action
 *    we cannot classify is worse than giving one away; false charges destroy
 *    trust and get reported as bugs.
 */

/** Tools that mutate desktop / input state. */
const DESKTOP_MUTATING = new Set([
  "keyboard_type",
  "type_text",
  "mouse_click",
  "move_mouse",
  "mouse_scroll",
  "mouse_drag",
  "press_key",
  "fill_field",
  "focus_window",
  "a11y_click",
  "desktop_agent",
]);

/** Shell / process control. */
const SHELL_MUTATING = new Set(["run_command", "shell_exec"]);

/** Browser actions that change page state (not pure reads). */
const BROWSER_MUTATING = new Set([
  "web_navigate",
  "web_click",
  "web_type",
  "web_agent_start",
  "web_agent_navigate",
  "web_agent_click",
  "web_agent_type",
  "web_agent_select",
  "web_agent_autofill",
  "web_agent_smart_fill",
  "web_agent_fill_profile",
  "web_agent_scroll",
  "web_agent_price_monitor",
  "web_agent_confirm",
  "web_agent_resume",
  "web_agent_stop",
]);

/** Writes that modify the user's existing data or the codebase. */
const FILE_MUTATING = new Set([
  "update_spreadsheet",
  "edit_file",
  "patch_source_file",
  "write_file",
  "delete_file",
  "move_file",
  "rename_file",
]);

/** External side effects (send / create on the user's accounts). */
const EXTERNAL_SIDE_EFFECT = new Set(["email_send", "email_draft_reply", "email_draft_new", "calendar_create_event"]);

const DEEP_TOOL_SET = new Set([
  ...DESKTOP_MUTATING,
  ...SHELL_MUTATING,
  ...BROWSER_MUTATING,
  ...FILE_MUTATING,
  ...EXTERNAL_SIDE_EFFECT,
]);

/**
 * Explicit free list. Kept for documentation + for the classifier's fast path;
 * anything not listed here still resolves free via the default.
 */
const FREE_TOOL_SET = new Set([
  // reading / analysis
  "read_file",
  "read_file_chunk",
  "read_spreadsheet",
  "list_directory",
  "search_code",
  "web_search",
  "web_fetch",
  "open_url",
  "fetch_url",
  "research_topic",
  "web_get_text",
  "web_get_html",
  "web_extract_links",
  "web_wait_for",
  "web_screenshot",
  "web_agent_screenshot",
  "web_agent_status",
  "web_agent_check_captcha",
  "web_agent_checkpoint",
  // observation (read-only)
  "take_screenshot",
  "perceive",
  "a11y_snapshot",
  "a11y_find",
  "get_windows",
  "get_mouse_position",
  "clipboard_read",
  // generating NEW local content
  "create_document",
  "create_spreadsheet",
  "create_presentation",
  "create_pdf",
  "create_chart",
  "create_diagram",
  "create_diagram_drawio",
  "create_svg",
  "create_qrcode",
  "generate_image",
  "edit_image",
  "generate_video",
  "edit_video",
  "generate_music",
  "transcribe_audio",
  "tts",
  // memory / knowledge / planning
  "memory_read",
  "memory_write",
  "memory_query",
  "recall_context",
  "query_knowledge",
  "list_knowledge",
  "read_document",
  "case_file",
  "plan_project",
  "track_progress",
  "get_active_plan",
  "manage_schedule",
  "yoy_health_check",
  "request_user_confirmation",
  "check_systems",
]);

/**
 * Classify a single tool name.
 * @param {string} toolName
 * @returns {boolean} true when the tool performs a billable Deep Task action.
 */
function isDeepTaskTool(toolName) {
  if (typeof toolName !== "string" || toolName.length === 0) return false;
  const name = toolName.trim();

  // Explicit winners first (free list is checked before generic prefixes so a
  // read-only web_* like web_screenshot never gets swept into automation).
  if (FREE_TOOL_SET.has(name)) return false;
  if (DEEP_TOOL_SET.has(name)) return true;

  // Family prefixes for tools added later that we have not enumerated yet.
  if (name.startsWith("web_agent_")) return !/screenshot|status|captcha|checkpoint/.test(name);
  if (name.startsWith("web_")) return !/screenshot|text|html|links|wait_for/.test(name);
  if (name.startsWith("a11y_")) return name === "a11y_click";
  if (name.startsWith("mouse_") || name.startsWith("keyboard_")) return true;

  // Unknown -> free (never charge for something we cannot classify).
  return false;
}

/**
 * Split a list of tool names into deep / free buckets (used by tests and by
 * the quota pre-flight check for multi-tool turns).
 * @param {string[]} toolNames
 */
function classifyTools(toolNames) {
  const deep = [];
  const free = [];
  for (const name of Array.isArray(toolNames) ? toolNames : []) {
    (isDeepTaskTool(name) ? deep : free).push(name);
  }
  return { deep, free };
}

module.exports = {
  isDeepTaskTool,
  classifyTools,
};
