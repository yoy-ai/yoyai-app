"use strict";
/**
 * tool-defs-platform.js — Phase-3 specialist + trace viewer + consolidated + MCP/skill setup
 * Verbatim zone (tool-defs.js lines 2846–3401) — AME Cycle 15 (2026-10-18)
 * Lineage pin: git show 38e4db0486:src/runtime/sdk/tool-defs.js
 */

const { jsonSchema } = require("ai");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { getPath } = require("../paths");
const { S, execTool } = require("./tool-state");

// ── Phase 3 Specialist Tools ──────────────────────────────────────────────────

const checkSystems = {
  description:
    "Check system health: disk usage, free memory, uptime. Returns healthy/warning/critical rating. Areas with no active monitor are reported as NOT MONITORED (never a false HEALTHY).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      focus: {
        type: "string",
        description:
          "What to check: 'all' (default), 'disk', 'memory'. Any other area reports NOT MONITORED unless a systems monitor is initialised.",
      },
    },
  }),
  execute: async ({ focus = "all" } = {}) => {
    // Try injected monitor first
    if (S._monitorSystems) {
      try {
        const r = await S._monitorSystems(focus);
        const icon = r.status === "critical" ? "🔴" : r.status === "warning" ? "🟡" : "✅";
        const alerts = r.alerts?.length
          ? "\n\n**Alerts:**\n" +
            r.alerts.map((a) => `• [${a.severity?.toUpperCase()}] ${a.area}: ${a.message}`).join("\n")
          : "";
        const metrics = Object.entries(r.metrics || {})
          .map(([k, v]) => `• ${k}: ${v}`)
          .join("\n");
        return `**System Health: ${icon} ${r.status.toUpperCase()}**\n\n${metrics}${alerts}`;
      } catch (e) {
        return `[SystemsMonitor error: ${e.message}]`;
      }
    }
    // Inline fallback — only disk + memory are measurable in-process.
    // Any other focus must answer NOT MONITORED, never a false ✅ HEALTHY.
    const INLINE_FOCUS = ["all", "disk", "memory"];
    if (!INLINE_FOCUS.includes(focus)) {
      return `**System Health: ⚪ NOT MONITORED**\n\n• focus: ${focus}\n• systems monitor not initialised in this build — '${focus}' was NOT checked\n• checkable now: 'disk', 'memory'`;
    }
    try {
      const { execSync } = require("child_process");
      const metrics = {};
      const alerts = [];
      let status = "healthy";

      // Disk check
      if (focus === "all" || focus === "disk") {
        try {
          const df = execSync("df -h / 2>/dev/null || echo N/A", { encoding: "utf8" }).trim();
          const line = df.split("\n").pop();
          const used = line.match(/(\d+)%/)?.[1];
          metrics.disk = used ? `${used}% used` : "unknown";
          if (parseInt(used, 10) > 90) {
            alerts.push({ severity: "critical", area: "disk", message: "Disk >90% full" });
            status = "critical";
          } else if (parseInt(used, 10) > 75) {
            alerts.push({ severity: "warning", area: "disk", message: "Disk >75% full" });
            status = status === "critical" ? "critical" : "warning";
          }
        } catch (_) {
          /* intentional, non-fatal: df probe is best-effort — failure is surfaced as the visible "check failed" metric, not swallowed */
          metrics.disk = "check failed";
        }
      }

      // Memory check
      if (focus === "all" || focus === "memory") {
        const totalGB = (os.totalmem() / 1073741824).toFixed(1);
        const freeGB = (os.freemem() / 1073741824).toFixed(1);
        const usedPct = (((os.totalmem() - os.freemem()) / os.totalmem()) * 100).toFixed(0);
        metrics.memory = `${freeGB}GB free / ${totalGB}GB (${usedPct}% used)`;
        if (parseInt(usedPct, 10) > 90) {
          alerts.push({ severity: "critical", area: "memory", message: "Memory >90% used" });
          status = "critical";
        }
      }

      // Uptime
      metrics.uptime = `${(os.uptime() / 3600).toFixed(1)} hours`;
      metrics.checked = "disk, memory only — systems monitor not initialised";

      const icon = status === "critical" ? "🔴" : status === "warning" ? "🟡" : "✅";
      const alertStr = alerts.length
        ? "\n\n**Alerts:**\n" + alerts.map((a) => `• [${a.severity.toUpperCase()}] ${a.area}: ${a.message}`).join("\n")
        : "";
      const metricStr = Object.entries(metrics)
        .map(([k, v]) => `• ${k}: ${v}`)
        .join("\n");
      return `**System Health: ${icon} ${status.toUpperCase()}** (inline fallback)\n\n${metricStr}${alertStr}`;
    } catch (e) {
      return `[SystemsMonitor fallback error: ${e.message}]`;
    }
  },
};

// Single owner: shared TaskPlanner envelope — missing injection -> not-initialized,
// throw -> error string. Was an identical if/try/catch/return tail in all 3 tools.
const _withPlanner = async (impl) => {
  if (!impl) return "[TaskPlanner not initialized]";
  try {
    return await impl();
  } catch (e) {
    return `[TaskPlanner error: ${e.message}]`;
  }
};
// Single owner: lazy task-planner formatter (was required inline at 3 call sites).
let _taskPlannerMod = null;
const _formatPlan = (plan) => {
  if (!_taskPlannerMod) _taskPlannerMod = require("./specialists/task-planner");
  return _taskPlannerMod.formatPlan(plan);
};

const planProject = {
  description:
    "Break a complex goal into wave-based execution plan with Grandmaster Protocol checks. Use for tasks spanning 2+ files or hours.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      goal: { type: "string", description: "What needs to be achieved — be specific" },
      constraints: { type: "string", description: "Optional: constraints, must-avoids, dependencies, time limits" },
    },
    required: ["goal"],
  }),
  execute: async ({ goal, constraints = "" }) =>
    _withPlanner(S._planProject && (async () => {
      const plan = await S._planProject(goal, constraints);
      return plan.error ? `[TaskPlanner error: ${plan.error}]` : _formatPlan(plan);
    })),
};

const trackProgress = {
  description: "Update wave status (pending/in-progress/done/blocked) on active project plan.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      note: { type: "string", description: "Progress note — what was done or what's blocked" },
      waveId: { type: "number", description: "Wave number to update status for (optional)" },
      waveStatus: { type: "string", description: "Wave status: 'done' | 'in-progress' | 'blocked' | 'pending'" },
      projectId: { type: "string", description: "Plan ID (omit to use active plan)" },
    },
    required: ["note"],
  }),
  execute: async ({ note, waveId, waveStatus, projectId } = {}) =>
    _withPlanner(S._trackProgress && (async () => {
      const result = S._trackProgress(projectId, note, waveId, waveStatus);
      if (!result.updated) return `[TaskPlanner: ${result.error || "Update failed"}]`;
      return `✅ Progress logged.\n\n${_formatPlan(result.plan)}`;
    })),
};

// ── [Wave 4B] Session Trace Viewer — read-only JSONL replay log ─────────────
// Lists recent agentic-run traces, or shows the full tool-call timeline of one run.
// Data source: <dataDir>/system/agent-traces/*.jsonl (written by ActionLedger).

// Single owner: newest-first .jsonl inventory of the trace dir (stat-fail rows sort last, mtime 0).
const _traceListFiles = (traceDir) =>
  fs
    .readdirSync(traceDir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => {
      try {
        return { f, mtime: fs.statSync(path.join(traceDir, f)).mtimeMs };
      } catch (_) {
        return { f, mtime: 0 };
      }
    })
    .sort((a, b) => b.mtime - a.mtime);

// Single owner: render one session's JSONL lines as the CALL/RESULT timeline.
const _traceRenderTimeline = (lines, safe) => {
  const out = [`📁 Trace: ${safe}`, ""];
  for (const line of lines) {
    try {
      const ev = JSON.parse(line);
      if (ev.event === "session_start") out.push(`▶ session start — ${new Date(ev.ts).toISOString()}`);
      else if (ev.event === "tool_call") out.push(`  ├─ CALL ${ev.tool}(${ev.argsBrief || ""}) [${ev.callId}]`);
      else if (ev.event === "tool_result")
        out.push(
          `  └─ ${ev.status} ${ev.tool} [${ev.callId}] ${ev.ms ? ev.ms + "ms" : ""}${ev.filePath ? " → " + ev.filePath : ""}${ev.errorHint ? " (" + ev.errorHint + ")" : ""}`,
        );
      else if (ev.event === "session_end")
        out.push(
          `⏹ session end — ${ev.tools} tools, ${ev.ok} ✅ / ${ev.fail} ❌, ${Math.round(ev.durationMs / 100) / 10}s`,
        );
    } catch {
      /* intentional, non-fatal: malformed trace lines are surfaced as visible "? unparsable line" markers, not swallowed */
      out.push(`  ? unparsable line: ${line.slice(0, 60)}`);
    }
  }
  return out.join("\n");
};

// Single owner: render the recent-sessions list (reads only last line = session_end meta).
const _traceListSessions = (files, traceDir, limit) => {
  const rows = [];
  for (const { f } of files.slice(0, limit)) {
    try {
      const content = fs.readFileSync(path.join(traceDir, f), "utf-8").trim();
      const lines = content.split("\n");
      const meta = lines.length > 1 ? JSON.parse(lines[lines.length - 1]) : null;
      const start = JSON.parse(lines[0] || "{}");
      rows.push(
        meta && meta.event === "session_end"
          ? `${f} — ${new Date(start.ts || meta.ts).toISOString()} | ${meta.tools} tools | ${meta.ok}✅ ${meta.fail}❌ | ${Math.round(meta.durationMs / 100) / 10}s`
          : `${f} — (incomplete: no session_end line)`,
      );
    } catch {
      /* intentional, non-fatal: unreadable session traces are surfaced as visible "(parse error)" rows, not swallowed */
      rows.push(`${f} — (parse error)`);
    }
  }
  return [`📋 Recent session traces (newest first):`, "", ...rows].join("\n");
};

const getSessionTrace = {
  description:
    "Read-only viewer for past agentic-session traces (tool call/result timeline, JSONL). With no args: lists recent sessions (time, tool count, pass/fail). With sessionFile: full event timeline of that run.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      sessionFile: {
        type: "string",
        description:
          "Trace file name from the list (e.g. run_1787..._ab12.jsonl). Optional — omit to list recent sessions.",
      },
      limit: { type: "number", description: "Max sessions to list (default 10, max 50)" },
    },
  }),
  execute: async (args = {}) => {
    if (!S._dataDir) return "[get_session_trace: no dataDir — traces not available]";
    const traceDir = getPath("agentTraces", S._dataDir);
    if (!fs.existsSync(traceDir)) return "No traces yet. Traces are written when tool-using sessions run.";

    const files = _traceListFiles(traceDir);

    // ── Mode 1: show one session's full timeline ──
    if (args.sessionFile) {
      const safe = path.basename(args.sessionFile); // no traversal
      const fp = path.join(traceDir, safe);
      if (!fs.existsSync(fp)) return `[get_session_trace: file not found: ${safe}]`;
      return _traceRenderTimeline(fs.readFileSync(fp, "utf-8").trim().split("\n"), safe);
    }

    // ── Mode 2: list recent sessions (read only last line = session_end meta) ──
    const limit = Math.min(Math.max(parseInt(args.limit, 10) || 10, 1), 50);
    return _traceListSessions(files, traceDir, limit);
  },
};

const getActivePlan = {
  description: "Show current project plan and wave status.",
  inputSchema: jsonSchema({ type: "object", properties: {} }),
  execute: async () =>
    _withPlanner(S._getActivePlan && (async () => _formatPlan(S._getActivePlan()))),
};

// [Wave 10 Cleanup] Removed: curateResearch, manageResearchTopics, getResearchBrief — replaced by manage_schedule + research_topic

// ── Consolidated Tools ────────────────────────────────────────────────────
// [Wave 9 Cleanup] Removed: volume, brightness — redundant, not useful for LLM per Boss directive

const manageSchedule = {
  description:
    "Schedule, list, or cancel tasks. action: create (natural-language schedule e.g. 'daily at 9am'), list, cancel (job_id).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["create", "list", "cancel", "cancel_all"],
        description: "What to do with the scheduler",
      },
      task: {
        type: "string",
        description: "Task description in plain English (required for create) — e.g. 'check the weather in your city'",
      },
      schedule: {
        type: "string",
        description:
          "When to run in plain English (required for create) — e.g. 'daily at 9am', 'in 10 minutes', 'every hour'",
      },
      prompt: {
        type: "string",
        description:
          "Rich prompt the LLM sees when the task fires — full context, instructions, output style. (optional; task field used as fallback)",
      },
      job_id: { type: "string", description: "Job ID to cancel (required for cancel — get IDs from action='list')" },
    },
    required: ["action"],
  }),
  execute: async (args) => {
    // ALWAYS route through RoutineAgent (wraps TaskScheduler with natural-language parsing)
    // Falls back to legacy execTool only if RoutineAgent is not yet initialized.
    if (S._routineAgent?.status?.().ready) {
      if (args.action === "list") {
        const result = S._routineAgent.listTasks("pending");
        if (!result.total) return "📋 No scheduled tasks.";
        const lines = result.tasks.map(
          (t) =>
            `• [ID: ${t.id}] ${t.message || t.type}` +
            (t.nextFireAt ? ` — next: ${new Date(t.nextFireAt).toLocaleString()}` : ""),
        );
        return `📋 ${result.total} pending task(s):\n${lines.join("\n")}`;
      }
      if (args.action === "cancel") {
        if (!args.job_id) return "❌ job_id required to cancel a task.";
        const r = S._routineAgent.cancelTask(args.job_id);
        return r.success ? `✅ Cancelled task ${args.job_id}` : `❌ Cancel failed: ${r.error}`;
      }
      if (args.action === "cancel_all") {
        const tasks = S._routineAgent.listTasks("pending");
        if (!tasks.total) return "📋 No scheduled tasks to cancel.";
        let cancelled = 0;
        for (const t of tasks.tasks) {
          S._routineAgent.cancelTask(t.id);
          cancelled++;
        }
        return `✅ Cancelled all ${cancelled} scheduled task(s).`;
      }
      // create
      if (!args.task || !args.schedule) return "❌ Both 'task' and 'schedule' are required to create a scheduled task.";
      const r = S._routineAgent.scheduleTask(args.task, args.schedule, args.prompt);
      if (r.error) return `❌ Schedule failed: ${r.error}`;
      return `✅ Scheduled: "${args.task}"\n📅 When: ${args.humanWhen || args.schedule}\n🆔 Job ID: ${r.taskId}`;
    }
    // Fallback: old cron path (pre-RoutineAgent)
    return execTool("manage_schedule", args);
  },
};

// ── MCP Setup (chatroom install flow — P0) ───────────────────────────
// Lets the LLM agent install catalog MCP servers on request: user says
// "help me set up Notion MCP" → LLM lists/installs via global.mcpManager.
// [debt cc40 2026-11-19] mcpSetup.execute CC40 → thin dispatcher — the four
// inline action branches relocated verbatim into these single-owner helpers.
// Call sites pass identical inputs (mgr/catalog/args); returns byte-identical.
// Single owner: mgr capability probes — pasted inline 7x (getAllServers 4x, getServerStatus 3x).
const _mcpServers = (mgr) => (mgr.getAllServers ? mgr.getAllServers() : []);
const _mcpServerStatus = (mgr, id) => (mgr.getServerStatus ? mgr.getServerStatus(id) : null);
// Single owner: server identity, lowercased (id else name) — was pasted inline 3x.
const _serverKey = (s) => (s.id || s.name || "").toLowerCase();
const _mcpList = (mgr, catalog) => {
  const installed = _mcpServers(mgr);
  const installedIds = new Set(installed.map(_serverKey));
  const lines = ["📋 MCP App Catalog — installable connections:", ""];
  for (const app of catalog) {
    const mark = installedIds.has(app.id) ? "✅ installed" : `setup: ${app.setup}`;
    lines.push(`• ${app.name} (${app.id}) — ${app.desc} [${mark}]`);
  }
  lines.push("", `Installed servers: ${installed.length}. Tell me which app to set up and I'll handle it.`);
  return lines.join("\n");
};

const _mcpStatus = (mgr, args) => {
  if (!args.app_id) return "app_id required for status.";
  const st = _mcpServerStatus(mgr, args.app_id);
  const inst = _mcpServers(mgr).find((s) => (s.id || s.name || "") === args.app_id);
  return JSON.stringify({ installed: !!inst, status: st || (inst ? inst.status : "not installed") }, null, 2);
};

const _mcpRemove = async (mgr, args) => {
  if (!args.app_id) return "app_id required for remove.";
  const servers = _mcpServers(mgr);
  const target = servers.find((s) => _serverKey(s) === args.app_id.toLowerCase());
  if (!target) return `"${args.app_id}" is not installed.`;
  const id = target.id || target.name;
  await mgr.removeServer(id);
  return `✅ Removed ${id}. Its tools are no longer available.`;
};

const _mcpInstall = async (mgr, catalog, args) => {
  if (!args.app_id) return "app_id required for install.";
  const app = catalog.find((a) => a.id === args.app_id.toLowerCase());
  if (!app) {
    return `Unknown app "${args.app_id}". Use action 'list' to see available apps.`;
  }
  // Already installed?
  const servers = _mcpServers(mgr);
  if (servers.some((s) => _serverKey(s) === app.id)) {
    const st = _mcpServerStatus(mgr, app.id);
    return `${app.name} is already installed (status: ${st || "unknown"}). Use action 'remove' first to reinstall.`;
  }
  if (!app.install) {
    return (
      `${app.name} needs manual setup (OAuth or complex config).\n` +
      `Docs: ${app.docs}\nAsk the user to open Extensions → Available Apps for the guided flow.`
    );
  }
  if (app.setup === "key" && !args.apiKey) {
    return (
      `${app.name} needs an API key.\n${app.keyHint || "Ask the user for their API key."}\n` +
      `Once provided, I'll install it with action='install', app_id='${app.id}', apiKey=<key>.`
    );
  }
  // Build install config, replacing __KEY__ placeholders
  let config;
  try {
    config = JSON.parse(JSON.stringify(app.install));
    if (args.apiKey) {
      const walk = (o) => {
        for (const k of Object.keys(o)) {
          if (typeof o[k] === "string") o[k] = o[k].replace(/__KEY__/g, args.apiKey);
          else if (o[k] && typeof o[k] === "object") walk(o[k]);
        }
      };
      walk(config);
    }
  } catch (e) {
    return `Failed to build config for ${app.name}: ${e.message}`;
  }
  try {
    await mgr.addServer(app.id, config);
    await mgr.startServer(app.id);
    const st = _mcpServerStatus(mgr, app.id);
    const toolsCount = Array.isArray(st?.tools) ? st.tools.length : "?";
    return (
      `✅ ${app.name} installed${st?.status === "connected" ? " and connected" : ` (status: ${st?.status || "starting"})`}.\n` +
      `Tools available: ${toolsCount}. You can now use ${app.name} tools.`
    );
  } catch (e) {
    return `❌ Failed to start ${app.name}: ${e.message}\nConfig was saved — check Extensions tab to retry.`;
  }
};

// Reads the same catalog as the Extensions tab (mcp-catalog.js).
const mcpSetup = {
  description:
    "List, install, or remove MCP app connections (Notion, GitHub, Stripe, Airtable, Figma, Google Drive, etc). " +
    "action 'list' shows the catalog + what's installed; 'install' adds and starts a server (apiKey needed for key-type apps); " +
    "'remove' disconnects. After install, the app's tools are immediately available to you.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "install", "remove", "status"],
        description:
          "list = show catalog + installed servers; install = add & start a server; remove = disconnect; status = check one server",
      },
      app_id: {
        type: "string",
        description: "App ID from the catalog (e.g. 'notion', 'github', 'stripe'). Required for install/remove/status.",
      },
      apiKey: {
        type: "string",
        description:
          "API key/token for key-type apps (required if the app's setup is 'key'). If the user hasn't provided it, ask them first.",
      },
    },
    required: ["action"],
  }),
  execute: async (args) => {
    const { getCatalog } = require("../../mcp/mcp-manager");
    const catalog = getCatalog();
    const mgr = global.mcpManager;
    if (!mgr) return "MCP manager not initialized in this process.";
    // ── dispatch (CC40 → thin): one single-owner helper per action ──
    if (args.action === "list") return _mcpList(mgr, catalog);
    if (args.action === "status") return _mcpStatus(mgr, args);
    if (args.action === "remove") return _mcpRemove(mgr, args);
    return _mcpInstall(mgr, catalog, args); // original fall-through tail
  },
};

const caseFile = {
  description: "Persistent project memory. action: start (new case), query (search by question), list (all active).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "query", "list"], description: "What to do" },
      case_name: { type: "string", description: "Case identifier (required for start and query)" },
      display_name: { type: "string", description: "Friendly name for the case (for start)" },
      folder_path: { type: "string", description: "Where to store the case (for start — optional)" },
      question: { type: "string", description: "Question to ask the case file (required for query)" },
    },
    required: ["action"],
  }),
  execute: async (args) => execTool("case_file", args),
};

// [Wave 10 Cleanup] Removed: researchHub — replaced by manage_schedule + research_topic

// ── P1 JIT Action Block (Wave 1) ────────────────────────────────────────────
// N sequential actions, ONE LLM trip. Engine: src/tools/block-run.js
// ── Skill Setup (chatroom skill install flow — "AI 幫你搵" half of hybrid model)
// Mirrors mcpSetup but drives the skill-installer pipeline (clone → detect →
// manifest → mcp-servers.json → plugin-slots.json → UI-visible in Extensions).
const skillSetup = {
  description:
    "Install, list, or remove SKILL PACKS (curated capability packs: Anthropic Official, Superpowers dev-workflow, etc). " +
    "action 'list' shows curated packs + what's installed; 'install' clones the pack and registers its skills " +
    "(they appear in Extensions → Skills and become active for you); 'remove' uninstalls. " +
    "For app CONNECTIONS (Notion, GitHub, Stripe) use mcp_setup instead.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "install", "remove"],
        description:
          "list = show curated skill packs + installed skills; install = add a pack; remove = uninstall a pack/skill",
      },
      pack_id: {
        type: "string",
        description:
          "Pack ID from the catalog (e.g. 'anthropic-official', 'superpowers-dev'). Required for install/remove.",
      },
    },
    required: ["action"],
  }),
  execute: async (args) => {
    const { SKILL_PACKS, getSkillCatalog } = require("../../mcp/skill-catalog");
    const skillInstaller = require("../../mcp/skill-installer");
    const electron = require("electron");
    const dataRoot = electron?.app?.getPath ? electron.app.getPath("userData") : null;
    if (!dataRoot) return "Cannot resolve instance dataRoot — skill installer unavailable in this process.";

    // ── list ────────────────────────────────────────────────────────
    if (args.action === "list") {
      const packs = getSkillCatalog(dataRoot);
      const lines = ["🧩 Skill Packs — curated capability packs:", ""];
      for (const p of packs) {
        const mark = p.installed ? "✅ installed" : `${p.contents?.length || "?"} skills · ${p.category}`;
        lines.push(`• ${p.name} (${p.id}) — ${p.desc} [${mark}]`);
      }
      try {
        const st = skillInstaller.status(dataRoot, true);
        if (st && Array.isArray(st.skills) && st.skills.length) {
          lines.push("", "Installed skills: " + st.skills.map((s) => s.id || s.name).join(", "));
        }
      } catch (_) {
        /* status optional */
      }
      lines.push("", "Tell me which pack to install and I'll handle it.");
      return lines.join("\n");
    }

    // ── remove ──────────────────────────────────────────────────────
    if (args.action === "remove") {
      if (!args.pack_id) return "pack_id required for remove.";
      try {
        skillInstaller.removeSkill(dataRoot, args.pack_id);
        return `✅ Removed skill pack "${args.pack_id}". Its skills are no longer active.`;
      } catch (e) {
        return `Failed to remove "${args.pack_id}": ${e.message}`;
      }
    }

    // ── install ─────────────────────────────────────────────────────
    if (!args.pack_id) return "pack_id required for install.";
    const pack = (SKILL_PACKS || []).find((p) => p.id === args.pack_id);
    if (!pack) {
      return (
        `Unknown pack "${args.pack_id}". Use action 'list' to see curated packs. ` +
        `(For arbitrary GitHub skill repos, install via Extensions → Skills & Tools.)`
      );
    }
    try {
      const result = skillInstaller.installSkill({
        instance: dataRoot, // absolute path → treated as dataRoot directly
        repo: pack.repo,
        ref: pack.ref,
        "skills-dir": pack.skillsDir,
        name: pack.id,
        displayName: pack.name,
        description: pack.desc,
        icon: pack.icon,
      });
      return (
        `✅ ${pack.name} installed — ${result?.skillsCount || pack.contents?.length || "?"} skill(s) registered and UI-visible in Extensions. ` +
        `Contents: ${(pack.contents || []).slice(0, 5).join(", ")}${(pack.contents || []).length > 5 ? ", …" : ""}`
      );
    } catch (e) {
      return `Failed to install ${pack.name}: ${e.message}`;
    }
  },
};

module.exports = {
  checkSystems,
  planProject,
  trackProgress,
  getSessionTrace,
  getActivePlan,
  manageSchedule,
  mcpSetup,
  caseFile,
  skillSetup,
};
