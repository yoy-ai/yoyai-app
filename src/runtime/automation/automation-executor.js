/**
 * automation-executor.js — W6: wire the orchestrator into ToolExecutor dispatch
 *
 * WHY: W1–W5 built the escalation ladder (orchestrator + adapters + recipes)
 * but nothing in tool-executor called it — the ladder existed in tests only.
 * This module is the final wire: automation clicks/types/fills now run
 * through the ladder (a11y → vision → …) with screenshot verification,
 * failure-pattern ingestion, and recipe read-back.
 *
 * Design constraints:
 *  - NEVER turn an existing success into a failure (advisory subsystems only)
 *  - Opt-in per tool: only the three automation entry points route here
 *  - Graceful degrade: if the orchestrator cannot be built, the direct
 *    handler path is used unchanged (zero behaviour change vs pre-W6)
 *  - Approval gates stay in tool-executor — this layer never bypasses them
 *
 * License: YOY Proprietary
 */

"use strict";

const { createWiredOrchestrator } = require("./orchestrator-adapters.js");
const { createLlmJudge } = require("./completion-judge-adapter.js");
const { createRecipeReadback } = require("./recipe-readback.js");
const fs = require("fs");
const path = require("path");

// ── Recipe store persistence (same lazy dataDir pattern as failure-patterns) ──
function _dataDir() {
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  try {
    return require("electron").app.getPath("userData");
  } catch (_) {
    return null;
  }
}

function _recipeStoreFile() {
  const d = _dataDir();
  if (!d) return null;
  return path.join(d, "system", "automation-recipes.json");
}

// ── Bounded warn-once budget for advisory failures ────────────────────
// WHY: this layer sits between tool dispatch and the automation ladder, and every
// catch below guards an advisory side-channel (logger, pattern ingest, recipe
// read-back). Swallowing them mutely makes "advisory healthy" and "advisory
// dead" look identical — the most expensive kind of invisibility.
// Bounded so a hot dispatch loop cannot flood the console.
const _AE_WARN_CAP = 8;
const _aeWarned = new Set();

/** Mark `code` as warned; true only the first time (cap-bounded). */
function _aeFirst(code) {
  if (_aeWarned.has(code) || _aeWarned.size >= _AE_WARN_CAP) return false;
  _aeWarned.add(code);
  return true;
}

/** Error tag — code/name only. Never err.message (paths + user content). */
function _aeTag(err) {
  if (!err || typeof err !== "object") return typeof err;
  return err.code || err.name || "Error";
}

const _wrapLogger = (executor) => ({
  debug: (...a) => {
    try {
      (executor && executor._logger && executor._logger.debug ? executor._logger : console).debug(...a);
    } catch (err) {
      if (_aeFirst("logger_debug")) {
        console.warn("[automation-executor] debug logger threw — ladder diagnostics degraded (" + _aeTag(err) + ")");
      }
    }
  },
});

/**
 * Build the wired orchestrator for a ToolExecutor instance.
 * Registers rung handlers that delegate back to the executor's own
 * primitives (a11y / vision / mouse) so the ladder reuses proven code.
 *
 * @param {ToolExecutor} executor live instance (has _a11yClick etc.)
 * @returns {object|null} { orchestrator, recipes, execute } or null when
 *                        prerequisites are missing (caller falls back direct)
 */
// ── single-owner helpers (mechanical extraction — behaviour-identical) ──────

/** Recipe read-back IO adapters for <dataDir>/system/automation-recipes.json. */
function _recipeAdapters(storeFile) {
  return {
    load: storeFile
      ? async () => {
          try {
            return JSON.parse(await fs.promises.readFile(storeFile, "utf8"));
          } catch (_) {
            return {};
          }
        }
      : undefined,
    save: storeFile
      ? async (entries) => {
          try {
            await fs.promises.mkdir(path.dirname(storeFile), { recursive: true });
            await fs.promises.writeFile(storeFile, JSON.stringify(entries));
          } catch (err) {
            /* persistence is best-effort — recipes are an optimisation */
            if (_aeFirst("recipe_persist")) {
              console.warn(
                "[automation-executor] recipe store write failed — learned rungs are memory-only (" + _aeTag(err) + ")",
              );
            }
          }
        }
      : undefined,
  };
}

/** onSuccess adapter: record a proven rung. Advisory only — a success must never become a failure here. */
function _recipeRecorder(recipes) {
  return async (ctx) => {
    try {
      await recipes.record(ctx);
    } catch (err) {
      if (_aeFirst("recipe_record")) {
        console.warn(
          "[automation-executor] recipe record failed — proven rungs will not persist (" + _aeTag(err) + ")",
        );
      }
    }
  };
}

/** Failure-patterns module (optional — null when not loadable; ladder degrades to no-op ingest). */
function _loadFailurePatterns() {
  try {
    return require("../../tools/failure-patterns.js");
  } catch (err) {
    if (_aeFirst("failure_patterns_load")) {
      console.warn(
        "[automation-executor] failure-pattern ingest unavailable — ladder failures will not be learned (" +
          _aeTag(err) +
          ")",
      );
    }
    return null;
  }
}

/** Register a11y + vision rungs, delegating to the executor's own primitives. */
function _registerRungs({ orchestrator, wrap, executor }) {
  const has = (name) => typeof executor[name] === "function";

  // a11y rung: a11y_find + click by description (cheapest, most precise)
  if (has("_a11yFind") && has("_a11yClick")) {
    orchestrator.register(
      "a11y",
      wrap(async (request) => {
        const res = await executor._a11yClick({ description: request.target, app: request.app });
        if (res && res.success) return res;
        return {
          success: false,
          error: (res && res.error) || "a11y rung failed",
          fallback: res && res.fallback,
        };
      }),
    );
  }

  // vision rung: a11y_find for coordinates + real mouse click
  if (has("_a11yFind") && has("_mouseClick")) {
    orchestrator.register(
      "vision",
      wrap(async (request) => {
        const found = await executor._a11yFind({ description: request.target, app: request.app });
        if (!found || !found.success || !Number.isFinite(found.x) || !Number.isFinite(found.y)) {
          return {
            success: false,
            error: (found && found.error) || "vision locate failed",
          };
        }
        const clicked = await executor._mouseClick(found.x, found.y);
        if (clicked && clicked.success) {
          return { success: true, output: `clicked (${found.x},${found.y})` };
        }
        return { success: false, error: (clicked && clicked.error) || "mouse click failed" };
      }),
    );
  }
}

/**
 * Build the wiring-layer execute(). Returns the orchestrator's native shape
 * {success, rung:{key,...}, output, attempts, escalated} — callers already
 * understand it (W1 contract). Wiring-layer invariant: execute() NEVER throws —
 * a broken ladder must surface as {success:false} so the dispatch-level
 * fallback stays reachable.
 */
function _makeExecute({ orchestrator, recipes }) {
  return async function execute(request, options) {
    let skipRungs;
    try {
      const suggested = await recipes.suggest(request);
      if (suggested) {
        // Start at the proven rung: skip everything cheaper. The ladder
        // still escalates normally if the suggestion turns out stale.
        skipRungs = _cheaperThan(suggested);
      }
    } catch (err) {
      /* no suggestion → walk from the bottom */
      if (_aeFirst("recipe_suggest")) {
        console.warn(
          "[automation-executor] recipe suggest failed — ladder starts from the bottom every time (" +
            _aeTag(err) +
            ")",
        );
      }
    }
    try {
      return await orchestrator.execute(request, { ...options, skipRungs });
    } catch (error) {
      return {
        success: false,
        error: "automation ladder internal error: " + (error && error.message ? error.message : String(error)),
      };
    }
  };
}

/**
 * Build the wired orchestrator for a ToolExecutor instance.
 * Registers rung handlers that delegate back to the executor's own
 * primitives (a11y / vision / mouse) so the ladder reuses proven code.
 *
 * @param {ToolExecutor} executor live instance (has _a11yClick etc.)
 * @returns {object|null} { orchestrator, recipes, execute } or null when
 *                        prerequisites are missing (caller falls back direct)
 */
function createAutomationExecutor(executor) {
  if (!executor || typeof executor !== "object") return null;

  // Primitives this wiring needs — a missing primitive means the rung is
  // reported "unavailable" by the orchestrator itself (G9: never hidden).
  const has = (name) => typeof executor[name] === "function";
  if (!has("_takeScreenshot")) return null;

  const logger = _wrapLogger(executor);

  // Recipe read-back: persist under <dataDir>/system/automation-recipes.json
  const recipes = createRecipeReadback(_recipeAdapters(_recipeStoreFile()));

  // Failure-patterns (optional — degrade to no-op when not loadable)
  const failurePatterns = _loadFailurePatterns();

  const { orchestrator, wrap } = createWiredOrchestrator({
    actionVerifier: executor._actionVerifier || null,
    // W1222 goal-level completion gate — now actually wired (2026-12-20).
    // Only fires when a caller supplies request.goal (see a11y_click/use_app
    // `goal` param); no goal = zero extra LLM calls.
    judge: createLlmJudge({ getConfig: () => executor.config || null, logger }),
    ingest: failurePatterns ? (packet) => failurePatterns.ingestPacket(packet) : undefined,
    markRecovered: failurePatterns ? (toolName, args) => failurePatterns.markRecovered(toolName, args) : undefined,
    onSuccess: _recipeRecorder(recipes),
    logger,
  });

  // ── Rung handlers: delegate to the executor's own primitives ──
  // cli rung: reserved for AppleScript/CLI automation — intentionally not
  // registered here; orchestrator reports it "unavailable" until wired.
  _registerRungs({ orchestrator, wrap, executor });

  const execute = _makeExecute({ orchestrator, recipes });
  return { orchestrator, recipes, execute };
}

// ── rung ordering (mirror of rung-registry CONTROL order) ──────────────────
const RUNG_ORDER = ["builtin", "app-harness", "cli", "browser", "a11y", "vision"];

/** All rung keys strictly cheaper than `key` (per RUNG_ORDER). */
function _cheaperThan(key) {
  const idx = RUNG_ORDER.indexOf(key);
  if (idx <= 0) return undefined;
  return RUNG_ORDER.slice(0, idx);
}

module.exports = { createAutomationExecutor };
