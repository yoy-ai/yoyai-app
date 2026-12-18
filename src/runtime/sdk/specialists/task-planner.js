/**
 * YOY TaskPlanner — Thinking Layer Specialist (Phase 3)
 *
 * Breaks complex goals into verifiable waves with risk analysis.
 * State persisted in FileManager — survives app restarts.
 * Plans don't exist in the conversation — they exist on disk.
 *
 * Uses MAIN model — planning quality is non-negotiable.
 *
 * Tools exposed:
 *   plan_project(goal, constraints)  — create or update a plan
 *   track_progress(projectId, note)  — log progress against active plan
 *   get_active_plan()                — return current plan status
 */

const { ToolLoopAgent, stepCountIs } = require("ai");
const { jsonSchema } = require("ai");
const { selectInternalModel } = require("../providers");
// [RUNTIM-12 2026-10-15] removed unused misnamed import — was `const path = require("fs")`; path.* never used in this file

// ── References ────────────────────────────────────────────────────────────────
let _fileManager = null;
const _lang = "en";
let _config = null;
let _dataDir = null;

function initTaskPlanner({ fileManager, config, dataDir }) {
  _fileManager = fileManager || null;
  _config = config || null;
  _dataDir = dataDir || null;
}

// ── State helpers ─────────────────────────────────────────────────────────────

const fs = require("fs");
const pth = require("path");
const logger = require('../../logger.js');
const { writeJsonAtomicSync } = require("../../util/atomic-write");

function _statePath() {
  if (!_dataDir) return null;
  const dir = _dataDir;
  fs.mkdirSync(dir, { recursive: true });
  return pth.join(dir, "task-planner.json");
}

function _loadState() {
  const p = _statePath();
  if (!p) return { plans: [], activePlanId: null };
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  return { plans: [], activePlanId: null };
}

function _saveState(state) {
  const p = _statePath();
  if (!p) return;
  try {
    writeJsonAtomicSync(p, state); // owner owns the per-call unique temp name
  } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
}

// ── Main: planProject ─────────────────────────────────────────────────────────

/**
 * Break a goal into a wave-based execution plan.
 * Saves plan to disk. Returns structured plan ready to execute.
 *
 * @param {string} goal         — what needs to be achieved
 * @param {string} [constraints] — constraints, must-avoids, dependencies
 * @returns {{ planId, goal, waves, risks, estimatedHours, nextAction }}
 */
async function planProject(goal, constraints = "") {
  if (!_config) return { error: "TaskPlanner not initialized" };

  const selected = selectInternalModel(_config);
  if (!selected) return { error: "No model available" };

  const state = _loadState();
  const planId = `plan-${Date.now()}`;

  const agent = new ToolLoopAgent({
    id: "task-planner",
    model: selected.model,
    tools: {}, // planning is pure generation — no tools needed
    instructions: `You are YOY's Task Planner. You break complex goals into discrete, verifiable execution waves.

Each wave must have:
- A clear name
- Specific files or artifacts to create/modify
- A binary done condition (not "improve X" — "X passes node --check and boot test")
- Estimated time in minutes

Apply the Grandmaster Protocol before planning:
1. State the REAL underlying problem in one sentence
2. What level are we operating at: Execution, System, or Position?
3. If this plan succeeds, what new problems appear?
4. Where does this go wrong? (pre-mortem)
5. Is any information missing that would change the plan?

**IMPORTANT: Write ALL wave names, tasks, risks, and descriptions in " + (_lang === "en" ? "English" : _lang) + " language. The user speaks " + (_lang === "en" ? "English" : _lang) + ".**

Return ONLY this JSON (no markdown):
{
  "planId": "${planId}",
  "goal": "restated clearly in one sentence",
  "realProblem": "underlying tension in one sentence",
  "level": "execution|system|position",
  "waves": [
    {
      "id": 1,
      "name": "Wave name",
      "tasks": ["specific task 1", "specific task 2"],
      "files": ["src/file.js"],
      "doneWhen": "binary done condition",
      "estimatedMinutes": 30,
      "status": "pending"
    }
  ],
  "risks": [
    { "risk": "specific risk", "mitigation": "how to handle it" }
  ],
  "estimatedHours": 2.5,
  "nextAction": "Exactly what to do first"
}`,
    stopWhen: stepCountIs(1),
    maxTokens: 2048,
  });

  const constraintBlock = constraints ? `\n\nConstraints / must-avoids:\n${constraints}` : "";

  logger.debug(`[TaskPlanner] 📋 Planning: "${goal.slice(0, 80)}" | model: ${selected.label}`);
  const start = Date.now();

  try {
    const result = await agent.generate({
      prompt: `Create an execution plan for this goal:\n\n"${goal}"${constraintBlock}`,
    });

    const text = result.text || "";
    let plan = null;
    try {
      const match = text.match(/\{[\s\S]*\}/);
      if (match) plan = JSON.parse(match[0]);
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}

    if (!plan) {
      plan = {
        planId,
        goal,
        waves: [
          { id: 1, name: "Execute", tasks: [goal], doneWhen: "Goal complete", estimatedMinutes: 60, status: "pending" },
        ],
        risks: [],
        estimatedHours: 1,
        nextAction: goal,
      };
    }

    // Persist to disk
    state.plans.push({ ...plan, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    state.activePlanId = plan.planId;
    _saveState(state);

    // Also save to FileManager if available
    if (_fileManager?._ready) {
      const summary = `# Plan: ${plan.goal}\n\nCreated: ${new Date().toISOString()}\nWaves: ${plan.waves?.length}\nEstimated: ${plan.estimatedHours}h\n\n${JSON.stringify(plan, null, 2)}`;
      await _fileManager
        .save(summary, `project plan ${plan.goal}`, "notes")
        .catch((e) => logger.debug("[TaskPlanner] file save error:", e.message));
    }

    const latencyMs = Date.now() - start;
    logger.debug(
      `[TaskPlanner] ✅ Plan created — ${plan.waves?.length} waves, ${plan.estimatedHours}h est | ${latencyMs}ms`,
    );

    return plan;
  } catch (e) {
    logger.debug("[TaskPlanner] ❌ Error:", e.message);
    return { error: `Planning failed: ${e.message}` };
  }
}

// ── Main: trackProgress ───────────────────────────────────────────────────────

/**
 * Log progress on the active plan. Updates wave status.
 *
 * @param {string} projectId  — plan ID (omit to use activePlanId)
 * @param {string} note       — progress update ("Wave 1 complete", "Blocked on X")
 * @param {number} [waveId]   — wave to mark as done/in-progress
 * @param {string} [waveStatus] — "done" | "in-progress" | "blocked"
 * @returns {{ updated: boolean, plan: object }}
 */
function trackProgress(projectId, note, waveId, waveStatus) {
  const state = _loadState();
  const planId = projectId || state.activePlanId;
  if (!planId) return { updated: false, error: "No active plan" };

  const planIdx = state.plans.findIndex((p) => p.planId === planId);
  if (planIdx === -1) return { updated: false, error: `Plan not found: ${planId}` };

  const plan = state.plans[planIdx];
  plan.updatedAt = new Date().toISOString();
  plan.log = plan.log || [];
  plan.log.push({ ts: new Date().toISOString(), note, waveId, waveStatus });

  // Update wave status if provided
  if (waveId !== undefined && plan.waves) {
    const wave = plan.waves.find((w) => w.id === waveId);
    if (wave && waveStatus) wave.status = waveStatus;
  }

  state.plans[planIdx] = plan;
  _saveState(state);

  logger.debug(`[TaskPlanner] 📝 Progress: ${note.slice(0, 60)}`);
  return { updated: true, plan };
}

// ── Main: getActivePlan ───────────────────────────────────────────────────────

/**
 * Return the active plan with current status.
 *
 * @returns {object|null} plan or null
 */
function getActivePlan() {
  const state = _loadState();
  if (!state.activePlanId) return null;
  return state.plans.find((p) => p.planId === state.activePlanId) || null;
}

/**
 * Format a plan for display in chat.
 *
 * @param {object} plan
 * @returns {string}
 */
function formatPlan(plan) {
  if (!plan) return "No active plan.";

  const waves = (plan.waves || [])
    .map((w) => {
      const icon =
        w.status === "done" ? "✅" : w.status === "in-progress" ? "🔶" : w.status === "blocked" ? "🔴" : "⬜";
      return `${icon} **Wave ${w.id}: ${w.name}** (${w.estimatedMinutes}min)\n  Done when: ${w.doneWhen}`;
    })
    .join("\n");

  const risks = (plan.risks || []).map((r) => `• ⚠️ ${r.risk} → ${r.mitigation}`).join("\n");

  return `**Plan: ${plan.goal}**\nLevel: ${plan.level || "execution"} | Est: ${plan.estimatedHours}h | Created: ${plan.createdAt?.split("T")[0] || "?"}

${waves}${risks ? `\n\n**Risks:**\n${risks}` : ""}

**Next action:** ${plan.nextAction || "—"}`;
}

module.exports = { initTaskPlanner, planProject, trackProgress, getActivePlan, formatPlan };
