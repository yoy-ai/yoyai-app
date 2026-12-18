"use strict";
/**
 * tool-defs-perception.js — Perception + A11y + AME + Capability Manifest
 * Verbatim zone (tool-defs.js lines 366–901) — AME Cycle 15 (2026-10-18)
 * Lineage pin: git show 38e4db0486:src/runtime/sdk/tool-defs.js
 */

const { jsonSchema } = require("ai");
const path = require("path");
const fs = require("fs");
const { getPath } = require("../paths");
const { noteOnce } = require("../once-log");
const { S, execTool, sessionWrittenKeys, laneBMemoryWriteErrors } = require("./tool-state");

// ── Perception + A11y Tools (Phase B) ──────────────────────────────────────

const perceive = {
  description:
    "PRIMARY PERCEPTION TOOL — Use this FIRST before any desktop action. " +
    "Combines accessibility tree (50ms, free) with vision (fallback for canvas/games). Returns structured elements with refs (@e1, @e2) for deterministic targeting. 5x faster and more accurate than screenshots. " +
    "ALWAYS call this BEFORE clicking or typing to find the right element. " +
    "Use description param to find a specific element, or omit for full screen scan.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: {
        type: "string",
        description: "What element to find (e.g., Save button, address bar, File menu). Omit for full screen scan.",
      },
      app: { type: "string", description: "Target app name to focus on" },
      forceRefresh: { type: "boolean", description: "Force refresh (ignore 3s cache)" },
    },
  }),
  execute: async (args) => {
    try {
      return await execTool("perceive", args || {});
    } catch (e) {
      return { success: false, error: "perceive failed: " + e.message };
    }
  },
};

const a11ySnapshot = {
  description:
    "Take an accessibility tree snapshot of the current screen or app. " +
    "Returns structured UI element tree with roles, labels, values, and positions. " +
    "Faster and more precise than vision, but only works on macOS. " +
    "Use for finding exact element positions and reading UI state.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      app: { type: "string", description: "Target app name (omit for full screen)" },
      depth: { type: "number", description: "Tree depth limit (default 5)" },
      interactive: { type: "boolean", description: "Only interactive elements (default true)" },
    },
  }),
  execute: async (args) => execTool("a11y_snapshot", args || {}),
};

// W37: AX action recording/replay — user demonstrates once, agent replays
const a11yRecord = {
  description:
    "Record real user UI actions (focus changes + typing) via AXObserver for N seconds. " +
    "Ask the user to demonstrate a workflow, then replay it with a11y_replay. " +
    "macOS only.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      seconds: { type: "number", description: "Recording duration 1-300s (default 10)" },
    },
  }),
  execute: async (args) => execTool("a11y_record", args || {}),
};

const a11yReplay = {
  description:
    "Replay previously recorded user actions (from a11y_record). " +
    "Finds each element by role+label then clicks/types. " +
    "DANGER labels (delete/purchase/sign-out) are always skipped.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      events: { type: "array", description: "Events array from a11y_record result" },
    },
  }),
  execute: async (args) => execTool("a11y_replay", args || {}),
};

const a11yFind = {
  description:
    "Find a specific UI element in the accessibility tree by description. " +
    "Returns the element with its exact position, size, role, and label. " +
    "Use before clicking to find precise coordinates.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: { type: "string", description: "What to find (e.g., Save button, Cancel, File menu)" },
      app: { type: "string", description: "Target app name" },
      role: { type: "string", description: "Element role (button, textField, menu, checkbox)" },
      // [W20 2026-10-17] expose W19 timeoutMs to LLM layer (bottom layer polls 250ms; use 2000-3000 for loading apps)
      timeoutMs: {
        type: "number",
        description:
          "Wait for element to appear if app/window is still loading (ms, max 10000). Use 2000-3000 for slow apps; default 0 = fail fast.",
      },
    },
    required: ["description"],
  }),
  execute: async (args) => execTool("a11y_find", args || {}),
};

// ── Desktop grounding (d-refs) ───────────────────────────────────────────────
// One accessibility snapshot → numbered `d`-refs → click by ref. Parses the REAL tool output measured 2026-11-18:
// {"success":true,"tree":"@e0 AXApplication \"loginwindow\"\n  @e1 ..."} — the tree already carries native refs, so this
// adds a shared namespace, not a second bridge, and dispatches to the audited `a11y_click`.
const desktopObserve = {
  description:
    "List the interactive elements of the frontmost app as d-refs (d1, d2, …). Prefer this over guessing role+label; " +
    "the list is what the accessibility tree says is actionable right now.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      app: { type: "string", description: "App name (optional; defaults to the frontmost app)" },
      limit: { type: "number", description: "Max elements (default 120)" },
    },
    additionalProperties: false,
  }),
  execute: async (args = {}) => {
    const grounding = require("../../tools/desktop-grounding");
    const raw = await execTool("a11y_snapshot", args.app ? { app: args.app } : {});
    return grounding.observeFromSnapshot(raw, { limit: args.limit, app: args.app });
  },
};

const desktopClickRef = {
  description: "Click the element a d-ref from desktop_observe points at. A ref from before a desktop change is refused.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { ref: { type: "string", description: "A d-ref, e.g. d3" } },
    required: ["ref"],
    additionalProperties: false,
  }),
  execute: async ({ ref }) => {
    const grounding = require("../../tools/desktop-grounding");
    const id = String(ref || "").trim().replace(/^d/i, "");
    if (!/^\d+$/.test(id)) return { ok: false, error: `not a d-ref: ${ref}` };
    const resolved = grounding.resolveRef(Number(id));
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const result = await execTool("a11y_click", { ref: resolved.native });
    grounding.invalidate(); // a click mutates the desktop: every existing ref is stale
    return { ok: true, id: Number(id), native: resolved.native, result };
  },
};

// ── One observation across both surfaces ─────────────────────────────────────
// The model should not have to know which surface an element lives on before it can see it. `auto` returns both, browser
// first (that is where the user's attention usually is), merged through one budget so a huge page cannot crowd out the
// desktop list.
const uiObserve = {
  description:
    "List actionable elements from the browser and/or the desktop in ONE list with b-refs and d-refs. Use this when you " +
    "do not yet know which surface the next step needs.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      surface: { type: "string", enum: ["auto", "browser", "desktop"], description: "Default auto (both)" },
      app: { type: "string", description: "Desktop app name (optional)" },
      limit: { type: "number", description: "Max total elements (default 200)" },
    },
    additionalProperties: false,
  }),
  execute: async ({ surface = "auto", app, limit } = {}) => {
    const { mergeObservations } = require("../../tools/ui-surface");
    const budget = Number.isFinite(limit) ? limit : 200;
    const observations = [];
    const problems = [];

    if (surface === "auto" || surface === "browser") {
      try {
        const page = await require("../../tools/web-browser-agent").getPage();
        const out = await require("../../tools/web-browser-grounding").observe(page);
        if (out.ok) observations.push({ surface: "browser", elements: out.items || [] });
        else problems.push(`browser: ${out.error}`);
      } catch (e) {
        problems.push(`browser: ${(e && e.message) || e}`);
      }
    }

    if (surface === "auto" || surface === "desktop") {
      try {
        const grounding = require("../../tools/desktop-grounding");
        const raw = await execTool("a11y_snapshot", app ? { app } : {});
        const out = grounding.observeFromSnapshot(raw, { app });
        if (out.ok) observations.push({ surface: "desktop", elements: out.elements || [] });
        else problems.push(`desktop: ${out.error}`);
      } catch (e) {
        problems.push(`desktop: ${(e && e.message) || e}`);
      }
    }

    const merged = mergeObservations(observations, { maxLines: budget });
    if (!merged.shown) return { ok: false, error: problems.join(" | ") || "no surfaces available" };
    // Problems on one surface must not hide a usable list from the other, but they must not be silent either.
    return { ok: true, ...merged, problems };
  },
};

// ── One action entry for both surfaces (b-refs and d-refs) ───────────────────
// The orchestration piece: the model sees one list (browser + desktop) and acts through one verb. Routing is delegated to
// ../../tools/ui-surface so the destination is the SAME audited tool it would have called directly.
const uiAct = {
  description:
    "Act on an element from webObserve (b-refs) or desktopObserve (d-refs). One entry for both surfaces: pass the ref and " +
    "what to do. A ref from before a change is refused rather than clicked.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      ref: { type: "string", description: "b<number> (browser) or d<number> (desktop)" },
      action: { type: "string", enum: ["click", "type"], description: "What to do (default click)" },
      text: { type: "string", description: "Text to type when action=type" },
    },
    required: ["ref"],
    additionalProperties: false,
  }),
  execute: async ({ ref, action = "click", text }) => {
    const { resolveAction } = require("../../tools/ui-surface");
    const route = resolveAction(ref, action);
    if (!route.ok) return { ok: false, error: route.error };

    if (route.surface === "browser") {
      const page = await require("../../tools/web-browser-agent").getPage();
      const grounding = require("../../tools/web-browser-grounding");
      // The shared namespace is `b12`; the browser grounding's internal form is `ref_12`. Translate at the boundary
      // instead of teaching either side the other's spelling.
      const want = `ref_${route.id}`;
      if (route.tool === "webClickRef") return grounding.clickRef(page, want);
      return { ok: false, error: `unsupported browser action ${action}` };
    }

    const grounding = require("../../tools/desktop-grounding");
    const resolved = grounding.resolveRef(route.id);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    // One result shape: a click "landed" must never be ambiguous. execTool's own barrier already turns successes into
    // failures visibly; this normalises the remaining shapes (success:true / ok:false / error string) into one.
    const { normalizeResult } = require("../../tools/ui-surface");
    if (route.tool === "fill_field") {
      // fill_field is label-based, not ref-based — the observation that produced the ref is where the label came from.
      const normalized = normalizeResult(
        await execTool("fill_field", { label: resolved.name, value: String(text || "") }),
      );
      grounding.invalidate();
      return { ...normalized, id: route.id, native: resolved.native };
    }
    const normalized = normalizeResult(await execTool("a11y_click", { ref: resolved.native }));
    grounding.invalidate();
    return { ...normalized, id: route.id, native: resolved.native };
  },
};

const desktopSense = {
  description:
    "Desktop perception layer — know what's happening on the desktop WITHOUT screenshots. " +
    "A resident daemon watches app launches/quits, window focus changes, window titles and window counts. " +
    "Any desktop mutation auto-invalidates the a11y snapshot cache, so a11y_snapshot is always fresh. " +
    "Use BEFORE desktop actions to check current state; use 'wait' to block until the desktop changes.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["status", "events", "wait", "unified", "browser_tabs", "focus_recover"],
        description:
          "status = current desktop state (apps + focus); events = recent event ring; wait = block until next desktop event; unified = desktop + browser tab snapshots in one view (W32); browser_tabs = live tab list across watched browsers; focus_recover = verify-gated FOCUS_LOST recovery ladder (W-E/P2-4b): refocus + settle, every rung verify-checked, returns recovered/unverified/exhausted with an explicit next-action hint (never blind retry)",
      },
      last: { type: "number", description: "For 'events': how many recent events (default 25)" },
      types: {
        type: "array",
        items: { type: "string" },
        description:
          "For 'wait': event types to wait for (app_launched, app_terminated, app_focus, window_title, window_count). Empty = any.",
      },
      timeoutMs: { type: "number", description: "For 'wait': max block time (default 10000, max 60000)" },
      expected: {
        type: "string",
        description:
          "For 'focus_recover': the app you were operating before focus was lost (e.g. 'Safari'). Required for focus_recover.",
      },
    },
    required: ["action"],
  }),
  execute: async (args) => {
    const { sense } = require("../../tools/desktop-sense");
    const a = args || {};
    if (!sense.isRunning()) {
      const started = sense.start();
      if (!started.ok) return { ok: false, error: started.error };
    }
    if (a.action === "status") return sense.status();
    if (a.action === "events") return sense.recentEvents(a.last || 25);
    if (a.action === "wait") return await sense.wait(a.types, a.timeoutMs || 10000);
    // [W-E/P2-4b FOCUS RECOVERY] Verify-gated ladder after a FOCUS_LOST verdict:
    // refocus -> verify -> settle -> verify. Honest states only (recovered /
    // unverified / exhausted) with an explicit next-action hint; blind retry is
    // structurally impossible to recommend. Best-effort: never throws.
    if (a.action === "focus_recover") {
      try {
        const { recoverFocus } = require("../../tools/focus-recovery");
        return await recoverFocus({ expected: a.expected || null, popupWindowMs: 3000 });
      } catch (e) {
        return { ok: false, state: "error", error: "focus_recover failed: " + (e && e.message) };
      }
    }
    // W32: unified perception — browser tabs feed the same stream
    if (a.action === "unified" || a.action === "browser_tabs") {
      const { watcher, safariWatcher, firefoxWatcher } = require("../../tools/browser-tab-watcher");
      if (!watcher.isRunning()) watcher.start();
      // [W34 2026-10-17 SAFARI-SENSE] Safari tabs join the SAME unified ring.
      // Fail-open by design: if Safari isn't running the poller just skips ticks.
      if (!safariWatcher.isRunning()) safariWatcher.start();
      // [W35 2026-10-17 FIREFOX-SENSE] Firefox tabs join the SAME unified ring.
      // Fail-open by design: no Firefox / no --start-debugging-server → skip ticks.
      if (!firefoxWatcher.isRunning()) firefoxWatcher.start();
      if (a.action === "browser_tabs") {
        const s = sense.unifiedStatus();
        const all = [];
        for (const b of s.browserSources || []) for (const t of b.tabs || []) all.push({ ...t, source: b.source });
        return {
          ok: true,
          tabs: all,
          watched: (s.browserSources || []).map((b) => b.source),
          extEvents: s.state ? s.state.extEvents : s.extEvents,
        };
      }
      return sense.unifiedStatus();
    }
    return { ok: false, error: `unknown action: ${a.action}` };
  },
};

const desktopAgentTool = {
  description:
    "Enter autonomous desktop mode for complex multi-step tasks. " +
    "Provides initial screen perception and a strategy plan. " +
    "After calling this, use perceive/a11y_find/a11y_click/mouse_click/keyboard_type in a loop to complete the task. " +
    "Use for tasks like 'Open Word and write a letter', 'Find and download a file', 'Organise my desktop'.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      task: { type: "string", description: "The autonomous task to perform" },
      maxSteps: { type: "number", description: "Maximum steps before stopping (default 15)" },
      perceiveFirst: { type: "boolean", description: "Auto-perceive screen before starting (default true)" },
    },
    required: ["task"],
  }),
  execute: async (args) => execTool("desktop_agent", args),
};

const a11yClick = {
  description:
    "Click a UI element via accessibility API (native AXPress when available, coordinate fallback). " +
    "More reliable than mouse_click for buttons and menus because it uses the OS accessibility layer. " +
    "Use a11yFind first to get the element reference, then pass it here.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: { type: "string", description: "What to click (e.g., Save button, File menu)" },
      app: { type: "string", description: "Target app name" },
      method: { type: "string", description: "Click method: native (AXPress), coordinate, or auto (default)" },
    },
    required: ["description"],
  }),
  execute: async (args) => execTool("a11y_click", args || {}),
};

const missionPlan = {
  description:
    "Plan a multi-unit mission from a high-level objective (Autonomous Mission Engine). " +
    "Returns a plan DAG with units, dependencies and a confirmation gate. READ-ONLY: " +
    "it does not execute anything. Present the plan to the user for confirmation.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      objective: { type: "string", description: "High-level objective, e.g. 'Translate the site into 11 languages'" },
      hints: { type: "string", description: "Optional hints: comma-separated constraints or known context" },
    },
    required: ["objective"],
  }),
  execute: async ({ objective, hints }) => {
    if (!S._ameFacade) return "[mission_plan: AME engine not available in this build]";
    try {
      const h = hints
        ? String(hints)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const plan = await S._ameFacade.planObjective(String(objective), h);
      // ── [G13 2026-10-17] user-facing PROPOSAL CARD ─────────────────────
      // The LLM must hand THIS to the user (not raw JSON): what it will do +
      // explicit confirm gate ("搞掂佢" / "唔使"). Raw plan JSON is appended
      // in a fenced block for the LLM's own use.
      let card = "";
      try {
        const UR = require("../ame/user-report");
        const missionId = (plan && (plan.id || plan.missionId)) || undefined;
        const units = (plan && (plan.units || (plan.plan && plan.plan.units))) || [];
        card = UR.formatProposal({ id: missionId, objective: String(objective), units }) + "\n\n";
      } catch (e) {
        // presentation must never break planning; record the first failure only.
        noteOnce("tool-defs-perception:formatProposal", e);
      }
      return card + "```json\n" + JSON.stringify(plan, null, 2) + "\n```";
    } catch (e) {
      return `[mission_plan error: ${e.message}]`;
    }
  },
};

const missionList = {
  description: "List mission ledgers on disk with status + cursor (Autonomous Mission Engine). READ-ONLY.",
  inputSchema: jsonSchema({ type: "object", properties: {} }),
  execute: async () => {
    if (!S._ameFacade || !S._ameFacade.missionsDir) return "[mission_list: no missions dir bound]";
    try {
      const fs2 = require("fs");
      if (!fs2.existsSync(S._ameFacade.missionsDir)) return "No missions yet.";
      const ids = fs2.readdirSync(S._ameFacade.missionsDir).filter((d) => {
        try {
          return fs2.statSync(require("path").join(S._ameFacade.missionsDir, d)).isDirectory();
        } catch (_) {
          return false;
        }
      });
      if (!ids.length) return "No missions yet.";
      const out = [];
      for (const id of ids.slice(0, 50)) {
        try {
          const store = S._ameFacade.openMission(id);
          const st = store.status ? store.status() : null;
          out.push({ id, status: st });
        } catch (_) {
          out.push({ id, status: "(unreadable)" });
        }
      }
      return JSON.stringify(out, null, 2);
    } catch (e) {
      return `[mission_list error: ${e.message}]`;
    }
  },
};

const missionStatus = {
  description:
    "Read one mission's full ledger: units, outcomes, cursor, journal tail (Autonomous Mission Engine). READ-ONLY.",
  inputSchema: jsonSchema({
    type: "object",
    properties: { missionId: { type: "string", description: "Mission id (from mission_list)" } },
    required: ["missionId"],
  }),
  execute: async ({ missionId }) => {
    if (!S._ameFacade) return "[mission_status: AME engine not available in this build]";
    try {
      const store = S._ameFacade.openMission(String(missionId));
      const st = store.status ? store.status() : { note: "no status()" };
      return JSON.stringify(st, null, 2);
    } catch (e) {
      return `[mission_status error: ${e.message}]`;
    }
  },
};

// ── [W13b 2026-10-17 AME-START] Mission start (confirmed → ACTIVE ledger) ───
// The KEYSTONE unlock: planning alone left every mission stuck in DRAFT — the
// LLM could plan but never START. This materialises a CONFIRMED plan into a
// durable ACTIVE ledger so the runtime (G11 routine-agent host + boot-resume)
// drives it autonomously. It NEVER runs the mission inline and NEVER exposes
// runMission/attachMissions/scheduleMission — execution stays in the runtime.
const missionStart = {
  description:
    "Start a CONFIRMED mission so the Autonomous Mission Engine drives it to " +
    "completion on its own. Call this ONLY after the user has explicitly " +
    "confirmed the proposal card (e.g. '搞掂佢' / 'yes, go'). It writes a durable " +
    "ACTIVE ledger and returns the mission id; the runtime resumes/executes it " +
    "(cross-session, zero hand-holding). It does NOT execute inline. " +
    "NEVER auto-start without user confirmation.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      objective: { type: "string", description: "The confirmed objective (same wording as the planned proposal)" },
      hints: { type: "string", description: "Optional comma-separated hints (constraints / known context)" },
    },
    required: ["objective"],
  }),
  execute: async ({ objective, hints }) => {
    if (!S._ameFacade) return "[mission_start: AME engine not available in this build]";
    if (!S._ameFacade.missionsDir) return "[mission_start: no missions dir bound]";
    try {
      const h = hints
        ? String(hints)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const plan = await S._ameFacade.planObjective(String(objective), h);
      if (!plan || !plan.ok) {
        return `[mission_start: plan invalid — ${((plan && plan.errors) || []).join("; ") || "unknown"}]`;
      }
      const id = "m-" + Date.now().toString(36);
      const store = S._ameFacade.openMission(id);
      // confirmed=true → status ACTIVE, ready for the runtime to drive.
      const data = S._ameFacade.materialise(store, plan, true);
      let card = "";
      try {
        const UR = require("../ame/user-report");
        if (typeof UR.formatStatus === "function") card = UR.formatStatus(data) + "\n\n";
      } catch (e) {
        // presentation must never break the start; record the first failure only.
        noteOnce("tool-defs-perception:formatStatus", e);
      }
      const out = {
        id,
        status: data && data.status,
        objective: String(objective),
        units: ((data && data.units) || []).length,
        note: "ACTIVE — the runtime (AME host) will drive this mission. Ask 'what is the mission doing?' for status.",
      };
      return card + "```json\n" + JSON.stringify(out, null, 2) + "\n```";
    } catch (e) {
      return `[mission_start error: ${e.message}]`;
    }
  },
};

// ── [H3 2026-10-17] Capability Manifest — progressive disclosure ───────────
// The manifest is injected into the system prompt in a COMPACT form. This tool
// pulls one system's FULL definition on demand, so a model can re-read exact
// when/how/guardrails without bloating the prompt. With no arg it lists all
// systems (id + name + one-line purpose).
const capabilityDescribe = {
  description:
    "Read YOY's Capability Manifest — the single source of truth for what YOY can DO and its unique runtime systems. " +
    "Layer 1 (domains) = capability AREAS: desktop, browser, app-control, documents, media, files, loop-engine, routine-agent, channels. " +
    "Layer 2 (systems) = unique orchestration: AME, DCI memory, Code Intelligence, ACO, topics, steering, scheduler, dedup guard, extensions, voice, security. " +
    "Pass a domain or system id for its FULL definition; omit it to list everything. " +
    "Use this whenever you are unsure whether YOY can do something — never guess, check here.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      system: {
        type: "string",
        description: "Domain or system id (e.g. 'documents', 'ame', 'dci', 'code-intelligence'). Omit to list all.",
      },
    },
  }),
  execute: async ({ system } = {}) => {
    let manifest;
    try {
      manifest = require("../capabilities/manifest.json");
    } catch (_) {
      return "[capability_describe: manifest not available in this build]";
    }
    const systems = (manifest && manifest.systems) || [];
    const domains = (manifest && manifest.domains) || [];
    if (!systems.length && !domains.length) return "[capability_describe: manifest is empty]";
    if (!system) {
      const out = [];
      if (domains.length) {
        out.push(`## 能力領域（What YOY can DO — ${domains.length}）`);
        for (const d of domains) out.push(`- **${d.id}** — ${d.name}: ${d.what}`);
      }
      if (systems.length) {
        out.push(``, `## 獨特 runtime 系統（${systems.length}）`);
        for (const s of systems) out.push(`- **${s.id}** — ${s.name}: ${s.purpose}`);
      }
      out.push(``, `傳 id 睇完整定義。`);
      return out.join("\n");
    }
    const key = String(system).trim().toLowerCase();
    const dHit =
      domains.find((d) => String(d.id).toLowerCase() === key) ||
      domains.find((d) => String(d.name).toLowerCase().includes(key));
    if (dHit) {
      return [
        `# ${dHit.name}  (domain id: ${dHit.id})`,
        ``,
        `**做乜（What）**`,
        dHit.what,
        ``,
        `**幾時用（When）**`,
        dHit.when,
        ``,
        `**工具（Actions）**`,
        dHit.actions,
      ].join("\n");
    }
    const hit =
      systems.find((s) => String(s.id).toLowerCase() === key) ||
      systems.find((s) => String(s.name).toLowerCase().includes(key));
    if (!hit) {
      const ids = domains.map((d) => d.id).concat(systems.map((s) => s.id));
      return `[capability_describe: no capability "${system}". Known ids: ${ids.join(", ")}]`;
    }
    return [
      `# ${hit.name}  (id: ${hit.id})`,
      ``,
      `**做乜（Purpose）**`,
      hit.purpose,
      ``,
      `**幾時用（When）**`,
      hit.when,
      ``,
      `**點用（How）**`,
      hit.how,
      ``,
      `**護欄（Guardrails）**`,
      hit.guardrails,
    ].join("\n");
  },
};

const memoryRead = {
  description: "Read a value from persistent memory by key.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      key: { type: "string", description: "Memory key to read (e.g. user_preferences, project_notes)" },
    },
    required: ["key"],
  }),
  execute: async ({ key }) => {
    if (!S._dataDir) return "[memory_read: data directory not set]";
    try {
      const memPath = path.join(getPath("memories", S._dataDir), `${key}.json`);
      if (!fs.existsSync(memPath)) return `[No memory found for key: ${key}]`;
      const data = JSON.parse(fs.readFileSync(memPath, "utf8"));
      sessionWrittenKeys.add(key); // track reads too — purge on /reset prevents cross-session leak
      if (data && typeof data === "object" && data.value !== undefined)
        return typeof data.value === "string" ? data.value : JSON.stringify(data.value, null, 2);
      return typeof data === "string" ? data : JSON.stringify(data, null, 2);
    } catch (e) {
      return `[memory_read error: ${e.message}]`;
    }
  },
};

const memoryWrite = {
  description: "Save to persistent memory for future conversations. Supports domain, priority, tags.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      key: { type: "string", description: "Memory key (e.g. user_preferences, project_notes)" },
      value: { type: "string", description: "Value to store — plain text or JSON string" },
      domain: {
        type: "string",
        enum: ["yoy_ai", "code", "project", "personal", "lessons"],
        description: "Domain classification (optional, default: personal)",
      },
      priority: {
        type: "string",
        enum: ["critical", "high", "normal", "reference"],
        description: "Priority level (optional, default: normal)",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Tags for filtering (optional)",
      },
    },
    required: ["key", "value"],
  }),
  execute: async ({ key, value, domain = "personal", priority = "normal", tags = [] }) => {
    if (!S._dataDir) return "[memory_write: data directory not set]";
    try {
      const memDir = getPath("memories", S._dataDir);
      fs.mkdirSync(memDir, { recursive: true });
      const _entry = { key, value, domain, priority, tags, updatedAt: new Date().toISOString() };
      const _memPath = path.join(memDir, `${key}.json`);
      if (fs.existsSync(_memPath)) {
        try {
          const _old = JSON.parse(fs.readFileSync(_memPath, "utf8"));
          if (_old.createdAt) _entry.createdAt = _old.createdAt;
        } catch (_) {
          laneBMemoryWriteErrors.createdAtRescueFailures += 1;
        }
      }
      if (!_entry.createdAt) _entry.createdAt = _entry.updatedAt;
      if (laneBMemoryWriteErrors.createdAtRescueFailures > 0 && !laneBMemoryWriteErrors.warned) {
        laneBMemoryWriteErrors.warned = true;
        console.warn(
          `[SDK] memory_write: could not read prior entry for "${key}" — original createdAt lost, re-seeded from updatedAt`,
        );
      }
      fs.writeFileSync(_memPath, JSON.stringify(_entry, null, 2), "utf8");
      sessionWrittenKeys.add(key);
      if (S._memoryMetadata) {
        S._memoryMetadata.recordMemory(key, { value, domain, priority, tags, source: "memory_write" });
      }
      return `Memory saved: ${key} [${domain}/${priority}]`;
    } catch (e) {
      return `[memory_write error: ${e.message}]`;
    }
  },
};
const generateImage = {
  description: "Generate an image from a text description using AI image generation.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      prompt: { type: "string", description: "Detailed description of the image to generate" },
      size: { type: "string", description: "Image size: 1024x1024, 1792x1024, or 1024x1792" },
      style: { type: "string", description: "Style: vivid or natural" },
      source_image_url: { type: "string", description: "Optional source image URL for image-to-image generation" },
    },
    required: ["prompt"],
  }),
  execute: async ({ prompt, size, style, source_image_url }) =>
    execTool("generate_image", { prompt, size, style, source_image_url }),
};

// ══════════════════════════════════════════════════════════════════════════════
// TIL v2.0 — NEW TOOLS (Charles Hill, 2026-03-31)
// All call through execTool() → tool-executor.js → real implementation
// ══════════════════════════════════════════════════════════════════════════════

// [C76 P1 FUSION 2026-10-20] One-call world view — spec pc-automation-fusion.md.
// DECLARED AMENDMENT appended AFTER the pinned zone body (r21 strip-verified).
const getSystemOverview = {
  description:
    "ONE-CALL GLOBAL PERCEPTION — fused world view of this machine: desktop window " +
    "titles (get_windows) + browser windows & tabs (CDP, probe-gated — never launches " +
    "a browser) + frontmost app a11y digest (depth 3). Fail-soft: each source reports " +
    "its own status (ok/unavailable/timeout/error) — one dead source never kills the " +
    "call. Read-only, zero side effects. Use BEFORE deciding desktop vs browser strategy.",
  inputSchema: jsonSchema({ type: "object", properties: {}, required: [] }),
  execute: async () => execTool("get_system_overview", {}),
};

module.exports = {
  uiObserve,
  uiAct,
  desktopObserve,
  desktopClickRef,
  perceive,
  a11ySnapshot,
  a11yRecord,
  a11yReplay,
  a11yFind,
  getSystemOverview,
  desktopSense,
  desktopAgentTool,
  a11yClick,
  missionPlan,
  missionList,
  missionStatus,
  missionStart,
  capabilityDescribe,
  memoryRead,
  memoryWrite,
  generateImage,
};
