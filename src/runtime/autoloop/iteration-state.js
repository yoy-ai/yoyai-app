/**
 * YOY AutoLoop — Iteration State Tracker
 *
 * Tracks findings, changes, and convergence across auto-loop iterations.
 * Each iteration produces a snapshot that feeds into convergence detection.
 *
 * Designed to be serializable (no circular refs) so it can be persisted
 * to disk for abort/resume and progress reporting.
 */

class IterationState {
  /**
   * @param {Object} opts
   * @param {string} opts.sessionId - Unique session ID
   * @param {'auto-test'|'auto-research'|'auto-debug'} opts.mode
   * @param {number} [opts.maxIterations=10]
   * @param {number} [opts.timeBudgetMs=900000] - 15min default
   */
  constructor({ sessionId, mode, maxIterations = 10, timeBudgetMs, noProgressBudgetMs } = {}) {
    this.sessionId = sessionId;
    this.mode = mode;
    this.maxIterations = maxIterations;
    this.startedAt = Date.now();
    this.timeBudgetMs = timeBudgetMs || this._defaultTimeBudget(mode);
    // Progress-driven stop budget. timeBudgetMs is ADVISORY (shown in UI only) and no longer
    // stops a task that keeps making real progress. Only a sustained absence of progress ends it.
    this.noProgressBudgetMs = noProgressBudgetMs || this._defaultNoProgressBudget(mode);
    this.lastProgressAt = this.startedAt;

    // Per-iteration records
    this.iterations = [];

    // Running totals
    this.totalFindings = 0;
    this.totalChanges = 0;
    this.totalTokensUsed = 0;

    // Convergence tracking
    this.cleanPassCount = 0; // consecutive iterations with 0 new findings
    this.converged = false;
    this.convergedAt = null;

    // Abort tracking
    this.aborted = false;
    this.abortReason = null;

    // Current iteration (mutable during execution)
    this._currentIteration = null;
  }

  // ── Time budgets per mode ──────────────────────────────────────

  _defaultTimeBudget(mode) {
    switch (mode) {
      case "auto-test":
        return 15 * 60 * 1000; // 15 min
      case "auto-debug":
        return 20 * 60 * 1000; // 20 min
      case "auto-research":
        return 60 * 60 * 1000; // 60 min
      case "deep-work":
      case "deep_work":
        return 25 * 60 * 1000; // 25 min — deep work runs longer tasks
      default:
        return 15 * 60 * 1000;
    }
  }

  // Progress-driven stop budget per mode: how long the loop may go WITHOUT real progress
  // (a finding, a change, or a non-error completed iteration) before it is treated as a dead
  // wait and stopped. Deliberately longer than a healthy iteration gap so a productive long
  // task is never cut off merely for taking long.
  _defaultNoProgressBudget(mode) {
    switch (mode) {
      case "auto-test":
        return 5 * 60 * 1000; // 5 min
      case "auto-debug":
        return 5 * 60 * 1000; // 5 min
      case "auto-research":
        return 6 * 60 * 1000; // 6 min
      case "deep-work":
      case "deep_work":
        return 8 * 60 * 1000; // 8 min
      default:
        return 5 * 60 * 1000;
    }
  }

  /** Record that the loop made real progress (resets the no-progress clock). */
  touchProgress() {
    this.lastProgressAt = Date.now();
  }

  // ── Iteration lifecycle ────────────────────────────────────────

  /** Start a new iteration. Returns the iteration number (1-based). */
  startIteration() {
    const num = this.iterations.length + 1;
    this._currentIteration = {
      num,
      startedAt: Date.now(),
      findings: [], // { id, severity, description, file?, line? }
      changes: [], // { file, type, description, before?, after? }
      tokensUsed: 0,
      completedAt: null,
      status: "running", // running | clean | found-issues | error
    };
    return num;
  }

  /** Record a finding (bug, gap, issue) during an iteration. */
  addFinding({ severity, description, file = null, line = null }) {
    if (!this._currentIteration) return;
    const id = `${this.sessionId}-${this._currentIteration.num}-${this._currentIteration.findings.length + 1}`;
    this._currentIteration.findings.push({ id, severity, description, file, line });
    this.lastProgressAt = Date.now();
  }

  /** Record a file change made during an iteration. */
  addChange({ file, type, description, before = null, after = null }) {
    if (!this._currentIteration) return;
    this._currentIteration.changes.push({ file, type, description, before, after });
    this.totalChanges++;
    this.lastProgressAt = Date.now();
  }

  /** Record token usage for the current iteration. */
  addTokens(count) {
    if (!this._currentIteration) return;
    this._currentIteration.tokensUsed += count;
    this.totalTokensUsed += count;
  }

  /** End the current iteration. Returns convergence assessment. */
  endIteration(status = null, parsed = null) {
    if (!this._currentIteration) return { converged: false };

    const iter = this._currentIteration;
    iter.completedAt = Date.now();
    iter.status = status || (iter.findings.length === 0 ? "clean" : "found-issues");

    this.totalFindings += iter.findings.length;
    this.iterations.push(iter);
    // Completion is a model signal, not a substitute for independent verification.
    // Errors, aborted turns and a pass that modifies files cannot certify completion.
    const eligible =
      !this.aborted && iter.status === "clean" && iter.findings.length === 0 && iter.changes.length === 0;
    const explicitConvergence = eligible && parsed?.convergedSignal === true;
    const isDeepWork = this.mode === "deep-work" || this.mode === "deep_work";
    const isGenuinelyClean = eligible && parsed?.cleanPass === true;
    this.cleanPassCount = isGenuinelyClean ? this.cleanPassCount + 1 : 0;
    if (explicitConvergence || (!isDeepWork && this.cleanPassCount >= 2)) {
      this.converged = true;
      this.convergedAt = Date.now();
      if (explicitConvergence) iter.convergedSignal = true;
    }

    // A non-error iteration that actually ran counts as real progress. Error/aborted iterations
    // do NOT — a run of them is exactly the dead wait the no-progress stop is meant to end.
    if (iter.status !== "error") this.lastProgressAt = Date.now();

    this._currentIteration = null;

    return {
      iterationNum: iter.num,
      findingsCount: iter.findings.length,
      changesCount: iter.changes.length,
      cleanPassCount: this.cleanPassCount,
      converged: this.converged,
      diminishingReturns: this._checkDiminishingReturns(),
      convergedSignal: explicitConvergence,
    };
  }

  // ── Convergence helpers ────────────────────────────────────────

  /** Check if findings are trending down (diminishing returns). */
  _checkDiminishingReturns() {
    if (this.iterations.length < 2) return false;
    const last = this.iterations[this.iterations.length - 1];
    const prev = this.iterations[this.iterations.length - 2];
    if (prev.findings.length === 0) return false;
    return last.findings.length < prev.findings.length * 0.5;
  }

  /** Check hard limits — should we stop? */
  shouldStop() {
    if (this.aborted) return { stop: true, reason: "aborted" };
    if (this.converged) return { stop: true, reason: "converged" };
    if (this.iterations.length >= this.maxIterations) return { stop: true, reason: "max-iterations" };

    // Progress-driven stop — NOT a hard total-duration cap. A productive task may run well past
    // the advisory timeBudgetMs; it is stopped only when real progress (a finding, a change, or a
    // non-error completed iteration) has been absent for noProgressBudgetMs. This lets long tasks
    // keep running (progress-driven, resumable) while ending genuine dead waits. Total runtime
    // stays bounded by maxIterations and the per-iteration execution timeout in the controller.
    const sinceProgress = Date.now() - this.lastProgressAt;
    if (sinceProgress >= this.noProgressBudgetMs) {
      return { stop: true, reason: "no-progress", noProgressMs: sinceProgress };
    }

    // Missing or failed results are not evidence of diminishing returns.
    // Keep the heuristic informational; explicit convergence and progress stops end work.
    return { stop: false };
  }

  /** Mark session as aborted. */
  abort(reason = "user-requested") {
    this.aborted = true;
    this.abortReason = reason;
    if (this._currentIteration) {
      this._currentIteration.status = "aborted";
      this._currentIteration.completedAt = Date.now();
      this.iterations.push(this._currentIteration);
      this._currentIteration = null;
    }
  }

  // ── Serialization ──────────────────────────────────────────────

  /** Get current iteration state (for progress reporting). */
  getProgress() {
    const elapsed = Date.now() - this.startedAt;
    const elapsedMin = Math.round(elapsed / 60000);
    const budgetMin = Math.round(this.timeBudgetMs / 60000);
    const currentIter = this._currentIteration || this.iterations[this.iterations.length - 1];

    return {
      sessionId: this.sessionId,
      mode: this.mode,
      iteration: this.iterations.length + (this._currentIteration ? 1 : 0),
      maxIterations: this.maxIterations,
      elapsedMin,
      budgetMin,
      totalFindings: this.totalFindings,
      totalChanges: this.totalChanges,
      totalTokensUsed: this.totalTokensUsed,
      converged: this.converged,
      aborted: this.aborted,
      currentFindings: currentIter?.findings?.length || 0,
      currentChanges: currentIter?.changes?.length || 0,
      cleanPassCount: this.cleanPassCount,
      lastProgressMin: Math.round((Date.now() - this.lastProgressAt) / 60000),
      noProgressMin: Math.round(this.noProgressBudgetMs / 60000),
    };
  }

  /** Serialize to JSON for persistence. */
  toJSON() {
    return {
      sessionId: this.sessionId,
      mode: this.mode,
      maxIterations: this.maxIterations,
      timeBudgetMs: this.timeBudgetMs,
      startedAt: this.startedAt,
      iterations: this.iterations,
      totalFindings: this.totalFindings,
      totalChanges: this.totalChanges,
      totalTokensUsed: this.totalTokensUsed,
      cleanPassCount: this.cleanPassCount,
      noProgressBudgetMs: this.noProgressBudgetMs,
      lastProgressAt: this.lastProgressAt,
      converged: this.converged,
      convergedAt: this.convergedAt,
      aborted: this.aborted,
      abortReason: this.abortReason,
    };
  }

  /** Restore from JSON. */
  static fromJSON(json) {
    const state = new IterationState({
      sessionId: json.sessionId,
      mode: json.mode,
      maxIterations: json.maxIterations,
      timeBudgetMs: json.timeBudgetMs,
      noProgressBudgetMs: json.noProgressBudgetMs,
    });
    state.startedAt = json.startedAt;
    state.lastProgressAt = json.lastProgressAt || json.startedAt || Date.now();
    state.iterations = json.iterations || [];
    state.totalFindings = json.totalFindings || 0;
    state.totalChanges = json.totalChanges || 0;
    state.totalTokensUsed = json.totalTokensUsed || 0;
    state.cleanPassCount = json.cleanPassCount || 0;
    state.converged = json.converged || false;
    state.convergedAt = json.convergedAt || null;
    state.aborted = json.aborted || false;
    state.abortReason = json.abortReason || null;
    return state;
  }
}

module.exports = { IterationState };
