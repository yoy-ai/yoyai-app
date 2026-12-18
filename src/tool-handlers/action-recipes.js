/**
 * Action Recipes Mixin — App Control Excellence P2
 * Records VERIFIED desktop action sequences (verify loop confirmed screen change)
 * so the LLM can reuse proven coordinates instead of re-cooking perceive→vision
 * cycles for repeat tasks. ADVISORY DATA ONLY — never auto-replayed. The LLM
 * decides to reuse, and every replayed action still goes through the verify loop.
 *
 * Safety:
 *   - Kill-switch: YOY_DISABLE_ACTION_RECIPES=1 (stops recording + listing)
 *   - Read-only surface: single list_action_recipes tool — no replay tool by design
 *   - Cap: 50 recipes, 30 steps each, text snippets truncated to 200 chars
 *
 * Store: <app data dir>/action-recipes.json — canonical via runtime/paths (atomic writes)
 *
 * v2: flush is DEBOUNCED (30s after last step) — a whole task sequence
 * accumulates in the buffer before persisting. Immediate write-through at
 * buf≥2 would cap every recipe at exactly 2 steps and defeat gap-splitting.
 */

// --- W1109 observability: bounded warn-once --------------------------------
// Recipes are ADVISORY, so a broken store must never break an action. But it
// must not vanish either: before this, a failed persist / migration / legacy
// read produced zero signal, so "the agent learns from verified actions" was
// silently false. One warn per failure code (cap 8 codes for the process
// lifetime) using err.code / err.name ONLY — never err.message, which can
// carry absolute paths or user text into logs.
const RECIPE_WARNED = new Set();
const RECIPE_WARN_CAP = 8;
function _recipeTag(err) {
  if (!err) return "unknown";
  return String(err.code || err.name || "unknown");
}
const recipeLog = {
  warn(code, err, detail) {
    try {
      if (RECIPE_WARNED.has(code) || RECIPE_WARNED.size >= RECIPE_WARN_CAP) return;
      RECIPE_WARNED.add(code);
      console.warn(
        `[ActionRecipes] ${code}${detail ? " (" + detail + ")" : ""} — non-fatal: ${_recipeTag(err)}`,
      );
    } catch (_e) {
      return; // observability must never break an action
    }
  },
};

let logger;
try { logger = require("../runtime/logger"); } catch (e) { logger = console; recipeLog.warn("logger_fallback", e); }

const os = require("os");
const path = require("path");
const { writeFileAtomicSync, writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const { scopedFs } = require("../runtime/util/scoped-fs");

const MAX_RECIPES = 50;
const MAX_STEPS_PER_RECIPE = 30;
const SESSION_GAP_MS = 5 * 60 * 1000; // steps >5min apart start a new recipe
const FLUSH_DEBOUNCE_MS = 30 * 1000;  // persist 30s after the last recorded step

function _recipeDisabled() {
  return process.env.YOY_DISABLE_ACTION_RECIPES === "1";
}

// Store path comes from runtime/paths getDataDir (Win: %APPDATA%/YOY AI, macOS:
// ~/Library/Application Support/YOY AI), never hardcoded — a hardcoded Mac
// convention once created a stray "Library" folder in Windows home dirs; the
// legacy Mac path below is only _recipeMigrateLegacy's source and last resort.
let _getDataDir;
try { ({ getDataDir: _getDataDir } = require("../runtime/paths")); } catch (e) { recipeLog.warn("paths_fallback", e); }

function _recipeStorePath() {
  const root =
    (_getDataDir && _getDataDir()) ||
    path.join(os.homedir(), "Library", "Application Support", "yoyai");
  return path.join(root, "action-recipes.json");
}

// One-time: copy legacy ~/Library/Application Support/yoyai store (pre-canonical
// Mac builds) to the canonical location so existing recipes are not lost.
function _recipeMigrateLegacy() {
  try {
    const legacy = path.join(
      os.homedir(), "Library", "Application Support", "yoyai", "action-recipes.json",
    );
    const canonical = _recipeStorePath();
    const src = scopedFs(path.dirname(legacy)), dst = scopedFs(path.dirname(canonical));
    if (src.exists(path.basename(legacy)) && !dst.exists(path.basename(canonical))) {
      writeFileAtomicSync(canonical, src.readText(path.basename(legacy)));
      logger.debug?.("[ActionRecipes] Migrated legacy store to " + canonical);
    }
  } catch (e) {
    // Legacy recipes stay where they are; canonical store starts empty.
    recipeLog.warn("legacy_migrate", e);
  }
}

// Single owner for store reads. Flush and list must agree on what a corrupt
// store means; each caller supplies its own warn code so the two surfaces stay
// distinguishable in logs.
function _recipeReadStore(warnCode) {
  try {
    const storePath = _recipeStorePath();
    const parsed = JSON.parse(scopedFs(path.dirname(storePath)).readText(path.basename(storePath)));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    recipeLog.warn(warnCode, e); // missing store = first run; corrupt = signal
    return [];
  }
}

function applyActionRecipesMixin(ToolExecutor) {
  ToolExecutor.prototype._recipeInit = function () {
    if (this.__recipeBuf === undefined) this.__recipeBuf = [];
    // _recipeMigrateLegacy() has its own catch and never throws — the old
    // try/catch here was dead code that also hid the migration signal.
    _recipeMigrateLegacy();
  };

  /**
   * Called by _executeWithVerify AFTER the verifier confirmed a real screen
   * change (action actually worked). Only verified actions become recipes.
   */
  ToolExecutor.prototype._recordRecipeStep = function (action) {
    try {
      if (_recipeDisabled() || !action) return;
      this._recipeInit();
      const step = { t: action.type || "unknown", ts: Date.now() };
      if (action.x !== undefined) step.x = Math.round(action.x);
      if (action.y !== undefined) step.y = Math.round(action.y);
      if (typeof action.text === "string") step.text = action.text.slice(0, 200);
      this.__recipeBuf.push(step);
      // Debounced flush — lets the whole task sequence accumulate first
      if (this.__recipeFlushTimer) clearTimeout(this.__recipeFlushTimer);
      this.__recipeFlushTimer = setTimeout(() => {
        this.__recipeFlushTimer = null;
        try { this._flushRecipeBuffer(); } catch (_e) { recipeLog.warn("flush_debounce", _e); }
      }, FLUSH_DEBOUNCE_MS);
      if (typeof this.__recipeFlushTimer.unref === "function") {
        this.__recipeFlushTimer.unref(); // never keep the process alive for this
      }
    } catch (e) {
      recipeLog.warn("record_step", e);
    }
  };

  /**
   * Persist buffered steps as recipes. Steps separated by > SESSION_GAP_MS
   * split into separate recipes (different task sessions).
   */
  ToolExecutor.prototype._flushRecipeBuffer = function () {
    try {
      if (this.__recipeFlushTimer) {
        clearTimeout(this.__recipeFlushTimer);
        this.__recipeFlushTimer = null;
      }
      this._recipeInit();
      const buf = this.__recipeBuf;
      if (_recipeDisabled()) {
        this.__recipeBuf = [];
        return;
      }
      if (!buf || buf.length < 2) return;

      // Split into session recipes by time gap
      const recipes = [];
      let cur = [buf[0]];
      for (let i = 1; i < buf.length; i++) {
        if (buf[i].ts - cur[cur.length - 1].ts > SESSION_GAP_MS) {
          recipes.push(cur);
          cur = [buf[i]];
        } else {
          cur.push(buf[i]);
        }
      }
      recipes.push(cur);

      const valid = recipes
        .filter((r) => r.length >= 2)
        .map((r) => r.slice(0, MAX_STEPS_PER_RECIPE));
      if (!valid.length) return;

      // Merge with existing store
      const storePath = _recipeStorePath();
      let all = _recipeReadStore("store_read");
      all.push(...valid);
      if (all.length > MAX_RECIPES) all = all.slice(all.length - MAX_RECIPES);

      // Per-call temp name (the old fixed "<store>.tmp" collided; r02 class).
      writeJsonAtomicSync(storePath, all);

      this.__recipeBuf = [];
      logger.debug?.(`[ActionRecipes] Saved ${valid.length} recipe(s) — store now ${all.length}`);
    } catch (_e) {
      // Disk full / EACCES / bad JSON: the verified steps are dropped. Non-fatal
      // for the action itself, but the "recipes are being learned" promise is not.
      recipeLog.warn("flush_persist", _e);
    }
  };

  /** Read-only recipe listing for the LLM (newest first, max 10). */
  ToolExecutor.prototype._listActionRecipes = async function () {
    try {
      if (_recipeDisabled()) {
        return {
          success: true,
          recipes: [],
          message: "Action recipes disabled (YOY_DISABLE_ACTION_RECIPES=1)",
        };
      }
      const all = _recipeReadStore("store_read_list");
      return {
        success: true,
        count: all.length,
        recipes: all.slice(-10).reverse(),
        message:
          `${all.length} saved action recipes (verify-loop-confirmed sequences). ` +
          `Newest first. Reuse coordinates to skip perceive/vision cycles — but ALWAYS ` +
          `verify results with perceive() after replaying.`,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  };
}

module.exports = { applyActionRecipesMixin };
