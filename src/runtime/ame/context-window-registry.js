const { DEFAULT_CONTEXT_WINDOW } = require("../sdk/context-defaults");
/**
 * AME — Context Window Registry (Wave G3)
 *
 * THE PROBLEM (verified from source, not assumed):
 *   src/runtime/context-budget.js hardcodes SOFT_LIMIT=120_000 and
 *   HARD_CEILING=200_000. So EVERY model — glm-5.3 (128k), Claude (200k),
 *   Gemini (1M) — was treated as if it had a 200k window. The model registry
 *   already carries a `contextWindow` field, but context-budget.js never read it.
 *
 *   The context window is NOT a fixed number. It FLOATS:
 *     2023: ~25k   →   2025: ~250k   →   2026: ~1M standard   →   …
 *   A mechanism pinned to a constant is wrong by construction.
 *
 * THE FIX (Boss's design intent):
 *   Resolve the REAL window per model, dynamically, via a cascade:
 *     exact model id  →  provider family  →  conservative default.
 *   Never guess high (under-filling a session is cheap; overflow is fatal).
 *   Calibrate live from the window the provider actually reports.
 *
 * Confidence levels:
 *   "exact"         — this exact model id is in the table
 *   "family"        — matched by provider family (e.g. claude-*)
 *   "conservative"  — safe default, model unknown
 *   "observed"      — calibrated from a real API response this session
 */

// ── Known windows (updated 2026-11-09: deepseek-flash/glm-5.3 = 1M per
//    Boss directive — 2026 mainstream window). Keys are lower-cased. ──
// Order matters only for readability; resolution is exact-then-family.
const EXACT_WINDOWS = Object.freeze({
  // Anthropic
  "claude-sonnet-5.5": 200000,
  "claude-haiku-5.5": 200000,
  "claude-opus-4.5": 200000,
  // OpenAI
  "gpt-6-sol": 400000,
  "gpt-6-luna": 400000,
  "gpt-4o": 128000,
  "gpt-4o-mini": 128000,
  // Google
  "gemini-2.5-pro": 1000000,
  "gemini-2.5-flash": 1000000,
  // xAI
  "grok-4.7": 256000,
  // Zhipu / GLM
  // glm-5.3 + deepseek-flash raised 128K -> 1M per Boss directive 2026-11-09:
  // both are Boss's active production models and are 1M-window models. Pinning
  // them at 128K made the 1M conservative fallback unreachable for exactly the
  // models it was raised for (exact table beats fallback in resolve()).
  "glm-5.3": 1000000,
  "glm-5.2": 128000,
  "glm-5.2-flash": 128000,
  // DeepSeek
  "deepseek-v3": 128000,
  "deepseek-flash": 1000000,
});

// Family fallbacks: matched by prefix when no exact id is found.
const FAMILY_WINDOWS = Object.freeze([
  { prefix: "claude", window: 200000 },
  { prefix: "gpt-6", window: 400000 },
  { prefix: "gpt-4", window: 128000 },
  { prefix: "gemini", window: 1000000 },
  { prefix: "grok", window: 256000 },
  { prefix: "glm", window: 1000000 },
  { prefix: "deepseek", window: 1000000 },
  { prefix: "qwen", window: 128000 },
  { prefix: "mistral", window: 128000 },
  { prefix: "llama", window: 128000 },
]);

// Conservative default when nothing matches. Raised 128K -> 1M per Boss
// directive 2026-11-09 (2026 mainstream window). Exact/family tables above
// still win for every known model, and a real overflow self-heals via
// failover CONTEXT_LIMIT_PATTERNS + relay _learnEffectiveContextCap().
const CONSERVATIVE_DEFAULT = 1000000;

// Output budget reserved for the model's own completion, per API call.
const DEFAULT_OUTPUT_RESERVE = 8192;

class ContextWindowRegistry {
  /**
   * @param {object} [opts]
   * @param {object} [opts.externalTable] - optional { modelId: window } from a live registry
   * @param {Function} [opts.now]
   */
  constructor(opts = {}) {
    this._now = opts.now || (() => Date.now());
    this._external = {};
    if (opts.externalTable && typeof opts.externalTable === "object") {
      for (const [k, v] of Object.entries(opts.externalTable)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) this._external[String(k).toLowerCase()] = n;
      }
    }
    // observed[id] = { window, at }  — live calibration from real API reports
    this._observed = {};
  }

  /**
   * Resolve the context window for a model.
   * @param {string} modelId
   * @returns {{ window:number, confidence:string, source:string }}
   */
  resolve(modelId) {
    const id = String(modelId || "")
      .toLowerCase()
      .trim();

    // 1. Live observation beats everything (it IS the truth).
    if (this._observed[id]) {
      return { window: this._observed[id].window, confidence: "observed", source: `observed:${id}` };
    }
    // 2. External registry (caller-supplied, authoritative for their install).
    if (this._external[id]) {
      return { window: this._external[id], confidence: "exact", source: `external:${id}` };
    }
    // 2.5 LEARNED CAP (2026-11-11): a real provider rejection teaches
    // context-cap-registry the true ceiling (e.g. deepseek-flash learned
    // 591,759 while this table optimistically said 1,000,000). MIN wins:
    // a learned cap may only ever LOWER the window, never raise it. This is
    // the wiring that was missing — updateObservedContext() existed but was
    // never called, so learned caps never reached the budget math.
    const _learned = this._learnedCap(id);
    const _applyLearned = (win, conf, src) =>
      _learned && _learned < win
        ? { window: _learned, confidence: "learned", source: `learned:${id}(table:${win})` }
        : { window: win, confidence: conf, source: src };

    // 3. Built-in exact table.
    if (EXACT_WINDOWS[id]) {
      return _applyLearned(EXACT_WINDOWS[id], "exact", `table:${id}`);
    }
    // 4. Family prefix match.
    for (const { prefix, window } of FAMILY_WINDOWS) {
      if (id.startsWith(prefix)) {
        return _applyLearned(window, "family", `family:${prefix}`);
      }
    }
    // 5. Conservative default — never guess high.
    return _applyLearned(CONSERVATIVE_DEFAULT, "conservative", "default");
  }

  /**
   * Calibrate from a real API report. Any observation overrides the table.
   * Guards against nonsense (0/negative/absurdly small) so a bad report cannot
   * crater the budget.
   * @param {string} modelId
   * @param {number} observedWindow
   */
  /**
   * Lowest learned ceiling recorded by context-cap-registry for this model.
   * Keys there are `provider/model`; we match on the model tail so a resolver
   * that only knows the model id still benefits. Never throws (hot path).
   * @param {string} id lower-cased model id
   * @returns {number|null}
   */
  _learnedCap(id) {
    try {
      const reg = require("../sdk/context-cap-registry");
      const caps = reg && typeof reg.allCaps === "function" ? reg.allCaps() : null;
      if (!caps) return null;
      let best = null;
      for (const [k, v] of Object.entries(caps)) {
        if (typeof v !== "number" || !(v > 0)) continue;
        const tail = String(k).includes("/") ? String(k).split("/").pop() : String(k);
        if (tail.toLowerCase() !== id) continue;
        best = best === null ? v : Math.min(best, v);
      }
      return best;
    } catch (_e) {
      return null; // registry unavailable → table/family wins (fail-open)
    }
  }

  updateObservedContext(modelId, observedWindow) {
    const id = String(modelId || "")
      .toLowerCase()
      .trim();
    const n = Number(observedWindow);
    if (!id) return null;
    if (!Number.isFinite(n) || n < 1000) return null; // reject garbage
    this._observed[id] = { window: Math.floor(n), at: this._now() };
    return this._observed[id];
  }

  /**
   * The usable input budget for a session on this model: the real window minus
   * the model's output reserve and a safety margin.
   * @param {string} modelId
   * @param {object} [opts] - { outputReserve, safetyMargin }
   */
  usableInputBudget(modelId, opts = {}) {
    const { window } = this.resolve(modelId);
    const reserve = Number.isFinite(opts.outputReserve) ? opts.outputReserve : DEFAULT_OUTPUT_RESERVE;
    const margin = Number.isFinite(opts.safetyMargin) ? opts.safetyMargin : 0;
    return Math.max(0, window - reserve - margin);
  }

  /** Snapshot of what this registry currently knows (for debugging / UI). */
  describe(modelId) {
    const r = this.resolve(modelId);
    return {
      model: modelId,
      window: r.window,
      confidence: r.confidence,
      source: r.source,
      usableInput: this.usableInputBudget(modelId),
    };
  }
}

module.exports = {
  ContextWindowRegistry,
  CONSERVATIVE_DEFAULT,
};
