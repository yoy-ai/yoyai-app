/**
 * orchestrator.js — Verifier-driven escalation across the unified automation ladder.
 * ─────────────────────────────────────────────────────────────────────────────
 * W1 of the Unified Automation Orchestrator plan: skeleton + rung wiring.
 *
 * WHAT IT DOES
 * Walks ./rung-registry.js in order and hands each request to the first rung
 * that has a registered handler. A rung that fails, throws, or fails
 * independent verification promotes to the NEXT rung automatically — the caller
 * never "chooses a layer" (fixes G2), and a missing capability is never
 * mistaken for a silent success (fixes G9).
 *
 * WHAT IT DELIBERATELY DOES NOT DO (yet — later waves)
 *   W3 replaces the open-only dead end with a real rung-5 hand-off.
 *   W4 adds runtime harness generation.
 *   W5 reads recipes back via the `onSuccess` hook + `learn` rung.
 *
 * CONTRACT
 *   execute() never throws and never rejects. Every attempt — including rungs
 *   with no handler — is reported in `attempts[]`. Callers decide what to do
 *   with a failure; the orchestrator never swallows one.
 *
 * License: YOY Proprietary
 */

const { CONTROL_RUNGS, FEEDBACK_RUNG_KEY, getRung, isKnownRung } = require("./rung-registry.js");

/** Unwrap a handler result into "did this succeed?" without trusting its shape. */
function resultOk(result) {
  if (result === undefined || result === null) return false;
  if (typeof result === "boolean") return result;
  if (typeof result === "object") {
    if (Object.hasOwn(result, "success")) return result.success !== false;
    if (Object.hasOwn(result, "ok")) return result.ok !== false;
    return true;
  }
  return true;
}

/** Best-effort human-readable reason from a handler result. */
function resultReason(result) {
  if (typeof result === "string" && result.trim()) return result.trim();
  if (result && typeof result === "object") {
    const candidate = result.error || result.reason || result.message;
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (candidate) return String(candidate);
  }
  return null;
}

/** Extract the payload a caller actually cares about. */
function resultOutput(result) {
  if (result && typeof result === "object" && Object.hasOwn(result, "output")) {
    return result.output;
  }
  return result === undefined ? null : result;
}

/** Turn any thrown value into a string. Never throws itself. */
function errorText(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error.trim();
  try {
    return String(error);
  } catch (_) {
    return "unknown error";
  }
}

class AutomationOrchestrator {
  /**
   * @param {object} [options]
   * @param {Function|object} [options.verifier]  (ctx) => {verified, reason} | {verify(ctx)}
   * @param {Function|object} [options.judge]     (ctx) => {goalMet, reason} | {judge(ctx)} — goal-level completion check
   * @param {Function} [options.classifier]       ({rung, status, reason}) => void
   * @param {object}   [options.metrics]          object with optional record({...}) method
   * @param {Function} [options.onSuccess]        recipe write-back hook: ({rung, request, output})
   * @param {object}   [options.logger]           logger with a debug() method
   * @param {number}   [options.maxEscalations]   hard cap on real rung attempts
   * @param {Array}    [options.ladder]           override ladder (tests / specialised profiles)
   */
  constructor(options = {}) {
    this._handlers = new Map();
    this._verifier = AutomationOrchestrator.normalizeVerifier(options.verifier);
    this._judge = AutomationOrchestrator.normalizeJudge(options.judge);
    this._classifier = typeof options.classifier === "function" ? options.classifier : null;
    this._metrics = options.metrics && typeof options.metrics === "object" ? options.metrics : null;
    this._onSuccess = typeof options.onSuccess === "function" ? options.onSuccess : null;
    this._logger = options.logger && typeof options.logger.debug === "function" ? options.logger : null;
    this._maxEscalations =
      Number.isFinite(options.maxEscalations) && options.maxEscalations > 0 ? Math.floor(options.maxEscalations) : null;
    this._ladder = Array.isArray(options.ladder) && options.ladder.length > 0 ? options.ladder.slice() : CONTROL_RUNGS;
    this._stats = {};
    this._resetStats();
  }

  /** Accept either a bare function or an object exposing verify(). */
  static normalizeVerifier(verifier) {
    if (typeof verifier === "function") return verifier;
    if (verifier && typeof verifier.verify === "function") {
      return (ctx) => verifier.verify(ctx);
    }
    return null;
  }

  /** Accept either a bare function or an object exposing judge(). Returns {goalMet, reason}. */
  static normalizeJudge(judge) {
    if (typeof judge === "function") return judge;
    if (judge && typeof judge.judge === "function") {
      return (ctx) => judge.judge(ctx);
    }
    return null;
  }

  /** The active ladder for this orchestrator. */
  get ladder() {
    return this._ladder;
  }

  /**
   * Attach a handler for a rung. Throws on an unknown rung key — fail fast at
   * wire-up time rather than discover a typo mid-task.
   * @param {string} rungKey
   * @param {Function} handler async (request, ctx) => {success, output}
   * @returns {AutomationOrchestrator} this (chainable)
   */
  register(rungKey, handler) {
    if (!isKnownRung(rungKey)) {
      throw new TypeError(`[AutomationOrchestrator] unknown rung key: ${String(rungKey)}`);
    }
    if (typeof handler !== "function") {
      throw new TypeError(`[AutomationOrchestrator] handler for "${rungKey}" must be a function`);
    }
    this._handlers.set(rungKey, handler);
    return this;
  }

  /** Register several handlers at once: { a11y: fn, vision: fn }. */
  registerMany(map = {}) {
    for (const [key, handler] of Object.entries(map)) {
      this.register(key, handler);
    }
    return this;
  }

  /** Detach a handler (idempotent). */
  unregister(rungKey) {
    this._handlers.delete(rungKey);
    return this;
  }

  // ── W2 wiring: post-construction hook replacement ───────────────────────
  // wireVerification() in ./verification-adapters.js attaches the real
  // ActionVerifier + failure-patterns through these setters. Fail fast on
  // bad input, accept null to detach.

  /** Replace the verifier (function or {verify()} object; null detaches). */
  setVerifier(verifier) {
    this._verifier = AutomationOrchestrator.normalizeVerifier(verifier);
    return this;
  }

  /** Replace the completion judge (function or {judge()} object; null detaches). */
  setJudge(judge) {
    this._judge = AutomationOrchestrator.normalizeJudge(judge);
    return this;
  }

  /** Replace the failure classifier (null detaches). */
  setClassifier(classifier) {
    this._classifier = typeof classifier === "function" ? classifier : null;
    return this;
  }

  /** Replace the success hook (null detaches). */
  setOnSuccess(onSuccess) {
    this._onSuccess = typeof onSuccess === "function" ? onSuccess : null;
    return this;
  }

  /** Keys that currently have a handler, in ladder order. */
  registeredKeys() {
    return this._ladder.filter((r) => this._handlers.has(r.key)).map((r) => r.key);
  }

  /** Keys with no handler yet — the wiring backlog, made explicit. */
  unavailableKeys() {
    return this._ladder.filter((r) => !this._handlers.has(r.key)).map((r) => r.key);
  }

  has(rungKey) {
    return this._handlers.has(rungKey);
  }

  /**
   * Success gates for a rung that reported success:
   *   1. independent verification (only for rungs flagged needsVerification)
   *   2. the goal-level completion judge (only when request.goal + judge wired)
   * Returns { blocked, status?, reason?, judged }.
   */
  async _successGates({ rung, request, result, options }) {
    const wantsVerification =
      rung.needsVerification === true && this._verifier && options.verify !== false && request.verify !== false;

    if (wantsVerification) {
      let verdict;
      try {
        verdict = await this._verifier({ rung, request, result });
      } catch (error) {
        verdict = { verified: false, reason: errorText(error) };
      }
      if (verdict && verdict.verified === false) {
        return {
          blocked: true,
          status: "unverified",
          reason: verdict?.reason || "verification found no change",
          judged: { blocked: false, goalMet: null, judgeReason: null },
        };
      }
    }

    const judged = await this._completionJudgeGate({ rung, request, result, options });
    if (judged.blocked) return { blocked: true, status: "goal_unmet", reason: judged.reason, judged };

    return { blocked: false, judged };
  }

  /** Copy the completion-judge verdict onto a success response (additive fields only). */
  _attachJudgeVerdict(response, judged) {
    if (!judged) return response;
    if (judged.goalMet === true) response.goalMet = true;
    if (judged.judgeReason) response.judgeReason = judged.judgeReason;
    return response;
  }

  /**
   * Completion-judge gate — goal-level success check (browser-use parity).
   * Only runs when the caller supplied `request.goal` AND a judge is wired.
   * Fail-open: a judge that throws is reported, never blocks a working rung.
   *
   * @returns {Promise<{blocked:boolean, reason?:string, goalMet:boolean|null, judgeReason:string|null}>}
   */
  async _completionJudgeGate({ rung, request, result, options }) {
    const goal = typeof request.goal === "string" ? request.goal.trim() : "";
    const wantsJudge = goal.length > 0 && this._judge && options.judge !== false && request.judge !== false;
    if (!wantsJudge) return { blocked: false, goalMet: null, judgeReason: null };

    let verdict = null;
    let judgeReason = null;
    try {
      verdict = await this._judge({ rung, request, result, output: resultOutput(result) });
    } catch (error) {
      judgeReason = errorText(error); // fail open — reported, never silent
    }
    if (verdict && verdict.goalMet === false) {
      const reason =
        (typeof verdict.reason === "string" && verdict.reason.trim()) || "completion judge: goal not met";
      return { blocked: true, reason, goalMet: null, judgeReason: reason };
    }
    if (verdict && typeof verdict.reason === "string" && verdict.reason.trim()) {
      judgeReason = verdict.reason.trim();
    }
    return { blocked: false, goalMet: verdict && verdict.goalMet === true ? true : null, judgeReason };
  }

  /**
   * Run a request down the ladder.
   *
   * @param {object} [request]  e.g. { target, action, args, goal, verify }
   * @param {object} [options]  { maxEscalations, skipRungs[], onlyRungs[] }
   * @returns {Promise<object>} never throws
   */
  async execute(request = {}, options = {}) {
    const startedAt = Date.now();
    const safeRequest = request && typeof request === "object" ? request : {};
    const safeOptions = options && typeof options === "object" ? options : {};

    const attempts = [];
    let lastReason = null;
    let realAttempts = 0;

    try {
      const skip = new Set(Array.isArray(safeOptions.skipRungs) ? safeOptions.skipRungs.filter(Boolean) : []);
      const only =
        Array.isArray(safeOptions.onlyRungs) && safeOptions.onlyRungs.length > 0
          ? new Set(safeOptions.onlyRungs)
          : null;
      const limit =
        Number.isFinite(safeOptions.maxEscalations) && safeOptions.maxEscalations > 0
          ? Math.floor(safeOptions.maxEscalations)
          : this._maxEscalations || this._ladder.length;

      const ladder = this._ladder.filter((r) => !skip.has(r.key) && (!only || only.has(r.key)));

      this._stats.runs += 1;

      for (const rung of ladder) {
        if (realAttempts >= limit) break;

        const handler = this._handlers.get(rung.key);
        if (typeof handler !== "function") {
          // Reported, never hidden — an unwired rung is a known gap, not a success.
          this._recordAttempt(attempts, rung, "unavailable", 0);
          continue;
        }

        const rungStartedAt = Date.now();
        realAttempts += 1;
        let result;

        try {
          result = await callHandlerWithRateLimitRetry(handler, safeRequest, { rung, orchestrator: this }, safeOptions);
        } catch (error) {
          // explicit promotion — never a silent failure (G9)
          lastReason = this._failAttempt(attempts, rung, "error", errorText(error), Date.now() - rungStartedAt);
          continue;
        }

        if (!resultOk(result)) {
          lastReason = this._failAttempt(
            attempts,
            rung,
            "failed",
            resultReason(result) || "rung reported failure",
            Date.now() - rungStartedAt,
          );
          continue;
        }

        // Success gates — independent verification, then the goal-level judge.
        const gate = await this._successGates({ rung, request: safeRequest, result, options: safeOptions });
        if (gate.blocked) {
          lastReason = this._failAttempt(attempts, rung, gate.status, gate.reason, Date.now() - rungStartedAt);
          continue;
        }

        // ── Success ──
        const output = resultOutput(result);
        this._recordAttempt(attempts, rung, "ok", Date.now() - rungStartedAt);
        this._stats.successes += 1;
        this._stats.escalations += Math.max(0, realAttempts - 1);
        this._stats.perRung[rung.key] = (this._stats.perRung[rung.key] || 0) + 1;

        const elapsedMs = Date.now() - startedAt;
        await this._afterSuccess({ rung, request: safeRequest, result, output, elapsedMs });

        const response = {
          success: true,
          rung: { id: rung.id, key: rung.key, label: rung.label, world: rung.world },
          output,
          raw: result,
          attempts,
          escalated: Math.max(0, realAttempts - 1),
          elapsedMs,
        };
        this._attachJudgeVerdict(response, gate.judged);
        this._record({ request: safeRequest, response, attempts });
        return response;
      }

      // ── Exhausted the ladder ──
      this._stats.failures += 1;
      this._stats.escalations += Math.max(0, realAttempts - 1);
      const elapsedMs = Date.now() - startedAt;
      const response = {
        success: false,
        rung: null,
        output: null,
        raw: null,
        attempts,
        escalated: Math.max(0, realAttempts - 1),
        elapsedMs,
        error: lastReason || "no registered rung could complete the request",
      };
      this._record({ request: safeRequest, response, attempts });
      return response;
    } catch (error) {
      // Defensive: execute() must never throw, even if the ladder itself is broken.
      this._stats.failures += 1;
      return {
        success: false,
        rung: null,
        output: null,
        raw: null,
        attempts,
        escalated: Math.max(0, realAttempts - 1),
        elapsedMs: Date.now() - startedAt,
        error: errorText(error),
      };
    }
  }

  getStats() {
    return {
      runs: this._stats.runs,
      successes: this._stats.successes,
      failures: this._stats.failures,
      errors: this._stats.errors,
      escalations: this._stats.escalations,
      perRung: { ...this._stats.perRung },
      // [AME W1110] Non-fatal hook failures. These were previously invisible:
      // a permanently broken feedback hook (classifier / recipe write-back /
      // onSuccess / metrics) meant the orchestrator reported success while its
      // learning loop silently died. Counts here make that observable.
      degraded: this._degradedSnapshot(),
      // Trail-of-the-trail: times _degrade() itself was interrupted mid-record.
      trailErrors: this._trailErrors,
    };
  }

  /** Copy of the degraded-hook trail, safe to hand to callers. */
  _degradedSnapshot() {
    const out = {};
    for (const [hook, entry] of this._degraded) {
      out[hook] = { count: entry.count, lastReason: entry.lastReason };
    }
    return out;
  }

  /**
   * Record a non-fatal hook failure — once per hook — so a degraded feedback
   * path is visible in the logs and in getStats() instead of dying silently.
   * Never throws: the trail itself must never break the run.
   */
  _degrade(hook, error) {
    try {
      const key = String(hook);
      const entry = this._degraded.get(key) || { count: 0, lastReason: null, warned: false };
      entry.count += 1;
      entry.lastReason = errorText(error);
      const firstTime = !entry.warned;
      entry.warned = true;
      this._degraded.set(key, entry);
      if (firstTime && this._logger) {
        const sink =
          typeof this._logger.warn === "function"
            ? this._logger.warn.bind(this._logger)
            : this._logger.debug.bind(this._logger);
        sink(`[AutomationOrchestrator] ${key} hook failed — run continues, feedback degraded: ${entry.lastReason}`);
      }
    } catch (error) {
      // The trail must never break the run — but it must not vanish either
      // (same rule that created this trail). Bounded: counted AND one bounded
      // line, because a bare counter left the REASON unrecoverable — a broken
      // _degrade logged nothing anywhere, so "trailErrors: 7" was the only
      // evidence the automation's feedback was dead. The injected logger is the
      // prime suspect in this path, so report on the global console instead of
      // routing back through the thing that just failed.
      this._trailErrors += 1;
      console.warn(
        `[AutomationOrchestrator] trail record failed (#${this._trailErrors}): ${String(errorText(error)).slice(0, 120)}`,
      );
    }
  }

  resetStats() {
    this._resetStats();
    return this;
  }

  // ── Internals ────────────────────────────────────────────────────────────

  /** Single owner: the attempts[] record shape (was hand-copied at 5 sites). */
  _recordAttempt(attempts, rung, status, ms, reason) {
    const record = { rung: rung.key, id: rung.id, status, ms };
    if (reason != null) record.reason = reason;
    attempts.push(record);
  }

  /** Single owner: a failing attempt = classifier hook + reason + record
   *  (the promotion triple was hand-copied at error/failed/unverified). */
  _failAttempt(attempts, rung, status, reason, ms) {
    this._noteAttempt(rung, status, reason);
    this._recordAttempt(attempts, rung, status, ms, reason);
    return reason;
  }

  _resetStats() {
    this._stats = {
      runs: 0,
      successes: 0,
      failures: 0,
      errors: 0,
      escalations: 0,
      perRung: {},
    };
    // [AME W1110] Degraded-hook trail resets with the stats it belongs to.
    this._degraded = new Map();
    this._trailErrors = 0;
  }

  _noteAttempt(rung, status, reason) {
    if (status === "error") this._stats.errors += 1;
    if (this._logger) {
      this._logger.debug(`[AutomationOrchestrator] rung "${rung.key}" ${status}: ${reason}`);
    }
    // Optional W2 hook: let failure-patterns classify before the next promotion.
    if (this._classifier) {
      try {
        this._classifier({ rung, status, reason });
      } catch (error) {
        // classifier is advisory only — a broken one must not break the run,
        // but it must not disappear either: record the degraded trail.
        this._degrade("classifier", error);
      }
    }
  }

  async _afterSuccess({ rung, request, result, output, elapsedMs }) {
    const learnHandler = this._handlers.get(FEEDBACK_RUNG_KEY);
    if (typeof learnHandler === "function") {
      try {
        await learnHandler({ rung, request, result, output, elapsedMs });
      } catch (error) {
        // recipe write-back is best-effort; the success already happened —
        // but a permanently broken write-back means the automation never learns.
        this._degrade("recipe-writeback", error);
      }
    }
    if (this._onSuccess) {
      try {
        await this._onSuccess({ rung, request, result, output, elapsedMs });
      } catch (error) {
        // same — never turn a success into a failure, but leave a trail
        this._degrade("onSuccess", error);
      }
    }
  }

  _record({ request, response, attempts }) {
    if (!this._metrics || typeof this._metrics.record !== "function") return;
    try {
      this._metrics.record({ request, response, attempts });
    } catch (error) {
      // metrics are observability only — a broken sink must not break the run,
      // but it must be counted or nobody ever finds out telemetry is dead.
      this._degrade("metrics", error);
    }
  }
}

/** Convenience factory so callers do not need `new`. */
function createOrchestrator(options = {}) {
  return new AutomationOrchestrator(options);
}

/** Resolve a rung by key/id through the orchestrator surface (thin pass-through). */
function rung(keyOrId) {
  return getRung(keyOrId);
}

// ── W1221 (2026-12-18): bounded 429 / rate-limit retry ─────────────────────
// A transient 429 from the model provider used to throw out of the rung
// handler and burn the rest of the ladder. Retry the SAME rung a small,
// bounded number of times (honouring Retry-After) before escalating.
const RATE_LIMIT_MAX_RETRIES = 2;
const RATE_LIMIT_BASE_DELAY_MS = 800;
const RATE_LIMIT_CAP_MS = 10000;

function isRateLimitError(error) {
  if (!error) return false;
  const status = Number(
    error.status || error.statusCode || (error.response && error.response.status) || 0,
  );
  if (status === 429) return true;
  const text = `${error.code || ""} ${error.message || ""} ${String(error)}`.toLowerCase();
  return /(^|\b)429\b|rate.?limit|too many requests|quota exceeded/.test(text);
}

function rateLimitDelayMs(error, attempt, baseMs) {
  const raw =
    (error && (error.retryAfter || error.retry_after || (error.headers && error.headers["retry-after"]))) ||
    null;
  const seconds = Number(raw);
  const first =
    Number.isFinite(seconds) && seconds > 0
      ? Math.min(seconds * 1000, RATE_LIMIT_CAP_MS)
      : baseMs;
  const delay = first * Math.pow(2, attempt);
  return Math.min(delay, RATE_LIMIT_CAP_MS);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callHandlerWithRateLimitRetry(handler, request, ctx, options) {
  const opts = options && typeof options === "object" ? options : {};
  const maxRetries =
    Number.isFinite(opts.rateLimitRetries) && opts.rateLimitRetries >= 0
      ? Math.floor(opts.rateLimitRetries)
      : RATE_LIMIT_MAX_RETRIES;
  const baseMs =
    Number.isFinite(opts.rateLimitBaseDelayMs) && opts.rateLimitBaseDelayMs >= 0
      ? opts.rateLimitBaseDelayMs
      : RATE_LIMIT_BASE_DELAY_MS;
  let attempt = 0;
  for (;;) {
    try {
      return await handler(request, ctx);
    } catch (error) {
      if (attempt >= maxRetries || !isRateLimitError(error)) throw error;
      await sleep(rateLimitDelayMs(error, attempt, baseMs));
      attempt += 1;
    }
  }
}

module.exports = { AutomationOrchestrator, createOrchestrator, rung };
