// [re-anchor 2026-12-25 brian] desktop_verify (desktop-lane verify tool) added to a11y family -> frozen 168 -> 169.
/**
 * r144 — _executeToolCore ROUTING PIN (prelude order + 149-case dispatch freeze)
 * [AME C553, 2026-11-02]
 *
 * tool-executor.js is next on the AME monster-file queue (the ~440-line
 * _executeToolCore prelude + the 149-label switch). Before any
 * knife touches that method, this pin freezes its observable routing
 * surface so a verbatim move cannot silently drop, add or re-point a case.
 *
 * Structure frozen here (post C520 "sealed thin" state):
 *   · prelude pipeline: abort-gate → write-alias → tilde-expand →
 *     source-alias → renderer broadcast → access-guard (exact ORDER)
 *   · main switch: 65 labels (desktop-core, a11y, media, memory, office families…)
 *   · default: nested switch: 84 labels (legacy web aliases → browser band)
 *   · every label is a 1-line delegator or a tiny action-guard router
 *
 * Gates:
 *   G1  prelude stage order — the 6 canonical markers appear strictly
 *       ascending in the prelude window (reordering the pipeline is a
 *       behaviour change, not a refactor)
 *   G2  dispatch freeze — the label set is EXACTLY the frozen 149, count
 *       included: adding/removing a tool without touching this pin fails
 *   G3  routing freeze — every tool still delegates to the same target
 *       method (a re-point is an API change)
 *   G4  every distinct delegate is LIVE on ToolExecutor.prototype at
 *       require time — catches un-wired / missing-require mixins, the
 *       C550 runtime-smoke class of bug, statically
 *   G5  action-guard routers stay guards: each guarded tool routes to a
 *       "@action"-qualified target that resolves to a live method
 *   G6  zero duplicate labels across the method (a label reaching both
 *       switches shadows its sibling — must fail loudly, not silently)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..", "..");
const TE_PATH = path.join(REPO, "src", "tool-executor.js");
const te = fs.readFileSync(TE_PATH, "utf8");

// ── stable window anchors ──
const METHOD_HEAD = "async _executeToolCore";
const SWITCH_OPEN = "switch (toolName) {";
const TAIL_ANCHOR = "// [AME C520] dynamic default arm";

const headAt = te.indexOf(METHOD_HEAD);
const switchAt = te.indexOf(SWITCH_OPEN, headAt);
const tailAt = te.indexOf(TAIL_ANCHOR, switchAt);

test("r144 fixture: method window anchors are locatable", () => {
  expect(headAt).toBeGreaterThan(-1);
  expect(switchAt).toBeGreaterThan(headAt);
  expect(tailAt).toBeGreaterThan(switchAt);
});

// ── routing extractor (same shape as the C553 freeze script) ──
function extractRouting(src) {
  const from = src.indexOf(SWITCH_OPEN);
  const to = src.indexOf(TAIL_ANCHOR, from);
  const win = src.slice(from, to);
  const map = {};
  let pending = [];
  for (const ln of win.split("\n")) {
    const c = ln.match(/case "([^"]+)":/);
    const r = ln.match(/return (?:await )?this\.(_[A-Za-z0-9]+)/);
    const g = ln.match(/if \(args\.action === "([^"]+)"\) return (?:await )?this\.(_[A-Za-z0-9]+)/);
    // [2026-11-07 C748 fix] multi-line case bodies (2026-11-05 G2 dedup gates):
    // `const _res = await this._X(args)` followed by post-record + `return _res`
    // is a first-class delegate — map it like a return-delegator, else the
    // pending queue bleeds into the NEXT case and poisons its routing.
    const d = ln.match(/const \w+ = (?:await )?this\.(_[A-Za-z0-9]+)/);
    // [2026-12-13] governance wrapper — `return _normalizeGovernanceResult(toolName,
    // await this._browserGovernance(toolName, args))` is a first-class delegate.
    // Without this branch the pending queue bleeds into the NEXT case and poisons
    // its routing (the whole browser band came out as _browserSiteConsent).
    const w = ln.match(/return _normalize\w+\(toolName, (?:await )?this\.(_[A-Za-z0-9]+)/);
    if (c) {
      pending.push(c[1]);
      continue;
    }
    if (g) {
      for (const t of pending) map[t] = g[2] + "@" + g[1];
      pending = [];
      continue;
    }
    if (w) {
      for (const t of pending) map[t] = w[1];
      pending = [];
      continue;
    }
    if (r) {
      for (const t of pending) map[t] = r[1];
      pending = [];
      continue;
    }
    if (d) {
      for (const t of pending) map[t] = d[1];
      pending = [];
      continue;
    }
  }
  return { map, win };
}

// ── G2/G3 fixture — frozen verbatim from the C553 snapshot ──
const FROZEN = {
  // [V6 P2/P3] live memory callbacks added after the original C553 freeze.
  recall_original: "_caseRecallOriginal",
  situation_record: "_caseSituationFamily", // 2026-12-22 (usr write-back tool)
  request_secure_login: "_caseSituationFamily", // 2026-12-23 (secure input card)
  request_secure_code: "_caseSituationFamily", // 2026-12-24 (OTP / 2FA code card)
  request_secure_details: "_caseSituationFamily", // 2026-12-24 (secure details card)
  memory_status: "_caseMemoryStatus",
  take_screenshot: "_caseDesktopCoreFamily",
  run_command: "_caseDesktopCoreFamily",
  shell_exec: "_caseDesktopCoreFamily",
  open_url: "_caseDesktopCoreFamily",
  read_file: "_caseDesktopCoreFamily",
  read_attachment: "_caseDesktopCoreFamily",
  save_file: "_caseDesktopCoreFamily",
  write_file: "_caseDesktopCoreFamily",
  duplicate_to_desktop: "_caseDesktopCoreFamily",
  clipboard_read: "_caseDesktopCoreFamily",
  clipboard_write: "_caseDesktopCoreFamily",
  keyboard_type: "_caseDesktopCoreFamily",
  type_text: "_caseDesktopCoreFamily",
  move_mouse: "_caseDesktopCoreFamily",
  mouse_click: "_caseDesktopCoreFamily",
  mouse_scroll: "_caseDesktopCoreFamily",
  press_key: "_caseDesktopCoreFamily",
  focus_window: "_caseDesktopCoreFamily",
  get_windows: "_caseDesktopCoreFamily",
  list_action_recipes: "_caseDesktopCoreFamily",
  search_failures: "_caseDesktopCoreFamily",
  mouse_drag: "_caseDesktopCoreFamily",
  a11y_snapshot: "_caseA11yFamily",
  a11y_find: "_caseA11yFamily",
  get_system_overview: "_caseA11yFamily",
  a11y_record: "_caseA11yFamily",
  a11y_replay: "_caseA11yFamily",
  a11y_click: "_caseA11yFamily",
  perceive: "_caseA11yFamily",
  desktop_agent: "_caseA11yFamily",
  desktop_verify: "_caseA11yFamily", // 2026-12-25 desktop-lane verify (window/pixel diff)
  fill_field: "_caseA11yFamily",
  find_local_file: "_caseDesktopCoreFamily", // 2026-12-24 (local path resolver)
  get_mouse_position: "_caseA11yFamily",
  generate_image: "_generateImage",
  generate_video: "_generateVideo",
  generate_music: "_generateMusic",
  edit_video: "_editVideo",
  create_document: "_deliverableDedupCheck", // [C748] dedup-gate moved to dispatcher (175667e17, sanctioned; r118 re-pinned same wave) — routes through dedup to _createDocument
  create_chart: "_createChart",
  create_presentation: "_createPresentation",
  create_spreadsheet: "_createSpreadsheet",
  create_qrcode: "_createQrcode",
  read_qrcode: "_readQRCode",
  // [w1131a] model-facing task list — routed to the todo family, like the other late-added tools
  todo_write: "_todoWrite",
  todo_read: "_todoRead",
  // [2026-12-05 block_run W8-followup] knowledge/memory query trio now has executor arms that delegate to the
  // SDK defs (tool-defs-knowledge.js) — one implementation, dispatched through the same family.
  memory_query: "_caseKnowledgeQueryFamily",
  query_knowledge: "_caseKnowledgeQueryFamily",
  list_knowledge: "_caseKnowledgeQueryFamily",
  create_3d_model: "_create3DModel",
  yoy_health_check: "_yoyHealthCheck",
  request_user_confirmation: "_requestUserConfirmation",
  create_diagram: "_createDiagram",
  create_diagram_drawio: "_createDiagramDrawio",
  edit_image: "_editImage",
  edit_media: "_editMedia",
  transcribe_audio: "_transcribeAudio",
  watch_video: "_watchVideo",
  watch_screen: "_watchScreen",
  tts: "_caseResidualFamily",
  create_svg: "_createSVG",
  analyze_project: "_caseCodeIntelFamily",
  query_project: "_caseCodeIntelFamily",
  impact_analysis: "_caseCodeIntelFamily",
  search_code: "_caseCodeIntelFamily",
  check_syntax: "_caseCodeIntelFamily",
  edit_file: "_caseCodeIntelFamily",
  module_map: "_caseCodeIntelFamily",
  project_report: "_caseCodeIntelFamily",
  case_file: "_queryCaseFile@query",
  web_navigate: "_webBrowser",
  web_screenshot: "_webBrowser",
  web_get_text: "_webBrowser",
  web_click: "_webBrowser",
  web_type: "_webBrowser",
  web_agent_start: "_webBrowser",
  web_agent_navigate: "_webBrowser",
  web_agent_screenshot: "_webBrowser",
  web_agent_click: "_webBrowser",
  web_agent_autofill: "_webBrowser",
  web_agent_type: "_webBrowser",
  web_agent_confirm: "_webBrowser",
  web_agent_status: "_webBrowser",
  web_agent_stop: "_webBrowser",
  web_agent_check_captcha: "_webBrowser",
  web_agent_fill_profile: "_webBrowser",
  web_agent_checkpoint: "_webBrowser",
  web_agent_downloads: "_webBrowser", // [BU-gap U2 2026-11-29] G11 downloads ledger
  web_agent_extract: "_webBrowser", // [re-anchor 2026-12-18] cell-loop one-call extraction
  web_agent_batch: "_webBrowser", // [re-anchor 2026-12-19] cell-loop Phase 2 bounded batch
  web_agent_resume: "_webBrowser",
  web_agent_smart_fill: "_webBrowser",
  web_agent_select: "_webBrowser",
  web_agent_scroll: "_webBrowser",
  web_agent_price_monitor: "_webBrowser",
  web_get_html: "_webBrowser",
  web_search_google: "_webBrowser",
  web_extract_links: "_webBrowser",
  web_wait_for: "_webBrowser",
  web_get_page_representation: "_webBrowser",
  web_select: "_webBrowser", // [re-anchor 2026-12-24] new tool
  web_upload: "_webBrowser", // [re-anchor 2026-12-24] file-input attach (was an orphaned engine)
  web_drag_drop: "_webBrowser", // [re-anchor 2026-12-24] trusted drag & drop (was an orphaned engine)
  file_dialog: "_caseDesktopCoreFamily", // [re-anchor 2026-12-24] native OS file-dialog probe + safe cancel (browser lane cannot see it)
  browser_tab_arbitrate: "_browserGovernance",
  browser_identity: "_browserGovernance",
  safari_control: "_browserGovernance",
  firefox_control: "_browserGovernance",
  browser_trusted_input: "_browserGovernance",
  browser_render_control: "_browserGovernance",
  browser_bridge: "_browserGovernance",
  browser_site_consent: "_browserSiteConsent",
  web_search: "_webSearch",
  get_weather: "_getWeather",
  get_news: "_getNews",
  web_fetch: "_webFetch",
  manage_schedule: "_listScheduled@list",
  build_and_deploy: "_buildAndDeploy",
  read_file_chunk: "_readFileChunk",
  write_source_file: "_writeSourceFile",
  patch_source_file: "_patchSourceFile",
  list_directory: "_caseFilesMemoryFamily",
  memory_read: "_caseFilesMemoryFamily",
  memory_write: "_caseFilesMemoryFamily",
  recall_context: "_caseFilesMemoryFamily",
  file_save_smart: "_caseFilesMemoryFamily",
  file_find_smart: "_caseFilesMemoryFamily",
  plan_project: "_casePlannerCriticFamily",
  analyze_structure: "_casePlannerCriticFamily",
  lint_code: "_casePlannerCriticFamily",
  challenge_decision: "_casePlannerCriticFamily",
  review_code: "_caseReviewFamily",
  git_status: "_caseGitTestsFamily",
  git_diff: "_caseGitTestsFamily",
  git_commit: "_caseGitTestsFamily",
  git_log: "_caseGitTestsFamily",
  run_tests: "_caseGitTestsFamily",
  research_topic: "_caseResearchFamily",
  email_read: "_caseEmailCalendarFamily",
  email_summary: "_caseEmailCalendarFamily",
  email_search: "_caseEmailCalendarFamily",
  email_classify: "_caseEmailCalendarFamily",
  email_extract_actions: "_caseEmailCalendarFamily",
  email_contact_insights: "_caseEmailCalendarFamily",
  email_draft_reply: "_caseEmailCalendarFamily",
  email_draft_new: "_caseEmailCalendarFamily",
  email_refine_draft: "_caseEmailCalendarFamily",
  email_submit_draft: "_caseEmailCalendarFamily",
  email_approve_draft: "_caseEmailCalendarFamily",
  email_reject_draft: "_caseEmailCalendarFamily",
  email_get_queued: "_caseEmailCalendarFamily",
  email_get_draft: "_caseEmailCalendarFamily",
  calendar_today: "_caseEmailCalendarFamily",
  calendar_upcoming: "_caseEmailCalendarFamily",
  calendar_meeting_prep: "_caseEmailCalendarFamily",
  calendar_find_free_slots: "_caseEmailCalendarFamily",
  calendar_check_conflicts: "_caseEmailCalendarFamily",
  calendar_create_event: "_caseEmailCalendarFamily",
  create_pdf: "_deliverableDedupCheck", // [C748] same dedup-dispatch re-point as create_document
  read_spreadsheet: "_readSpreadsheet",
  update_spreadsheet: "_updateSpreadsheet",
  track_progress: "_trackProgress",
  get_active_plan: "_getActivePlan",
  // [2026-11-12 C916 re-pin] 149 -> 150: #1765 (5c4ce9f75) landed the
  // record_screen MP4 tool + Microsoft scope parity and added the case label
  // without touching this pin. Measured live diff at re-pin: live 150 vs
  // frozen 149, ADDED exactly record_screen -> _recordScreen, REMOVED 0,
  // value mismatches 0 — legit feature evolution, zero regression. Pinned BY
  // NAME below so a future silent drop/re-point of record_screen still reds.
  record_screen: "_recordScreen",
};

const live = extractRouting(te);

// ── G1: prelude pipeline ORDER ──
const PRELUDE_MARKERS = [
  [".currentRunSignal()", "abort gate asks the calling run first"],
  ["normalizeFileWriteArgs(toolName, args)", "write-path alias (P3-28)"],
  ["expandTildeArgs(args)", "tilde expansion (P3-9)"],
  ["normalizeSourceToolArgs(toolName, args)", "source-trio alias (P3-27)"],
  ["this.mainWindow && !this.mainWindow.isDestroyed()", "renderer broadcast"],
  ["checkAccess(toolName", "desktop access guard (PR #202)"],
];

// [AME C554] the prelude band moved VERBATIM to
// tool-handlers/executor-prelude-family.js (_executeToolPrelude) — G1 follows
// the code (C510 pin-sync convention). The host keeps a thin facade that hands
// (possibly rewritten) args to the verbatim dispatch half; the ORDER of the
// pipeline is still a behaviour contract wherever the bytes live.
const PRELUDE_MIXIN = path.join(REPO, "src", "tool-handlers", "executor-prelude-family.js");
const preludeSrc = fs.readFileSync(PRELUDE_MIXIN, "utf8");
const preludeWin = preludeSrc.slice(
  preludeSrc.indexOf("async _executeToolPrelude"),
  preludeSrc.indexOf("return { __pass: true, args };"),
);

test("G1: prelude stages appear, strictly in canonical order", () => {
  let last = -1;
  for (const [marker, why] of PRELUDE_MARKERS) {
    const at = preludeWin.indexOf(marker);
    expect(at, `prelude marker missing: ${why} (${marker})`).toBeGreaterThan(-1);
    expect(at, `prelude marker out of order: ${why}`).toBeGreaterThan(last);
    last = at;
  }
});

// ── G2: dispatch freeze (count + set) ──
test("G2a: label count is exactly the frozen 169", () => {
  // [w1131a] 151 -> 153 (todos); 2026-12-05 -> 156 (knowledge trio);
  // 2026-12-13 -> 157 (browser_site_consent)
  // 2026-12-18 -> 158 (web_agent_extract)
  // 2026-12-19 -> 159 (web_agent_batch)
  // 2026-12-22 -> 160 (situation_record)
  // 2026-12-23 -> 161 (request_secure_login)
  // 2026-12-24 -> 162 (request_secure_code)
  // 2026-12-24 -> 163 (request_secure_details)
  // 2026-12-24 -> web_select added (dropdown primitive)
  // 2026-12-24 -> web_upload added (file-input attach)
  // 2026-12-24 -> web_drag_drop added (trusted drag & drop)
  // 2026-12-24 -> file_dialog added (native OS file-dialog probe/cancel)
  // 2026-12-24 -> find_local_file added (local path resolver) -> 168
  // 2026-12-25 -> desktop_verify added (desktop-lane window/pixel verify) -> 169
  const labelCount = (live.win.match(/case "/g) || []).length;
  expect(labelCount).toBe(Object.keys(FROZEN).length);
});

test("G2b: label set matches the freeze byte-for-byte", () => {
  const nowSorted = Object.keys(live.map).sort();
  const frozenSorted = Object.keys(FROZEN).sort();
  expect(nowSorted).toEqual(frozenSorted);
});

// ── G3: routing freeze ──
test("G3: every tool delegates to the same frozen target", () => {
  const diffs = [];
  for (const [tool, target] of Object.entries(FROZEN)) {
    if (live.map[tool] !== target) diffs.push(`${tool}: ${target} -> ${live.map[tool] ?? "UNROUTED"}`);
  }
  expect(diffs, `routing drifted:\n${diffs.join("\n")}`).toEqual([]);
});

// ── G4: delegates are live at require time ──
test("G4: every distinct delegate exists on ToolExecutor.prototype", () => {
  const { ToolExecutor } = require(path.join(REPO, "src", "tool-executor.js"));
  const targets = [...new Set(Object.values(FROZEN).map((t) => t.split("@")[0]))];
  const dead = targets.filter((m) => typeof ToolExecutor.prototype[m] !== "function");
  expect(dead, `un-wired mixins (C550 smoke class): ${dead.join(", ")}`).toEqual([]);
});

// ── G5: action-guard routers stay guards ──
test("G5: guarded tools route via @action targets to live methods", () => {
  const { ToolExecutor } = require(path.join(REPO, "src", "tool-executor.js"));
  const guards = Object.entries(FROZEN).filter(([, t]) => t.includes("@"));
  expect(guards.length).toBeGreaterThanOrEqual(2); // C553 snapshot: manage_schedule + case_file (2 guards)
  const dead = guards.filter(([, t]) => typeof ToolExecutor.prototype[t.split("@")[0]] !== "function");
  expect(dead, `guard router with dead target: ${dead.join(", ")}`).toEqual([]);
});

// ── G6: no duplicate labels across the whole method ──
test("G6: zero duplicate case labels (shadowing must be loud)", () => {
  const labels = live.win.match(/case "([^"]+)":/g).map((l) => l.slice(6, -2));
  const seen = new Set();
  const dups = labels.filter((l) => (seen.has(l) ? true : (seen.add(l), false)));
  expect(dups, `labels present in BOTH switches: ${dups.join(", ")}`).toEqual([]);
});
