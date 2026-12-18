/**
 * YOY Self-Refine Loop — Invisible Quality Improvement (Phase 4)
 *
 * Phase 1: Quality Gate (heuristic + LLM-as-Judge)
 * Phase 2: + Verifier (objective syntax/file checks)
 *          + Reflection (learn from failures)
 *          + Checkpointing (crash recovery)
 *          + Stream replacement (user sees refined result)
 * Phase 4: + Safety Guard (token budget, convergence detection, git rollback)
 *          + Time budget (prevent runaway loops)
 *          + Diminishing returns detection
 *
 * INTEGRATION POINT: relay.js
 *   const result = await this.refineLoop.run(params); // same interface as YAR.run()
 *
 * STREAMING BEHAVIOR:
 *   - Simple tasks: stream directly through YAR (zero overhead)
 *   - Complex tasks: YAR runs once, evaluate, refine silently if needed
 *     Stream is sent normally. If refinement produces a better response,
 *     the relay replaces the old stream bubble with the refined content.
 *
 * SAFETY (Phase 4):
 *   - Token budget: max 50K tokens per run (prevents API cost explosions)
 *   - Time budget: max 45s per run (prevents user-facing hangs)
 *   - Convergence: stop if score stagnates or oscillates (no improvement)
 *   - Git rollback: if refinement touches code files, snapshot first
 */



const {
  preTriage,
  triage,
  heuristicCheck,
  llmEvaluate,
  buildRefinementPrompt,
  MAX_REFINE_PASSES,
} = require("./quality-gate");
const { verify } = require("./verifier");
const reflection = require("./reflection");
const checkpoint = require("./checkpoint");
const logger = require('../logger.js');
const { createSafetyGuard } = require("./safety-guard");

// [FIX 2026-09-11] Death-spiral guard — error responses are NOT refinable.
// When every cascade failover fails (quota exhausted / keys rejected), YAR
// returns error text ("Error: ⚠️ API key rejected…" / failover hints).
// The quality gate can never pass on error text (no user keywords), so
// refining it burns quota the agent doesn't have → death spiral → silent
// agent death with no reply. Detect error-shaped content and skip the loop.
const _ERROR_RESPONSE_RE = /^(>|Error: ⚠️|Error:)/;

function isErrorResponse(content) {
  if (!content || typeof content !== "string") return false;
  const t = content.trim();
  if (_ERROR_RESPONSE_RE.test(t)) return true;
  if (t.includes("API key rejected")) return true;
  if (t.includes("AI quota exceeded")) return true;
  if (t.includes("Auto-switching:") && t.includes("primary model unavailable")) return true;
  if (/network connection dropped after several retries/i.test(t)) return true;
  return false;
}


class RefineLoop {
  /**
   * @param {Object} deps
   * @param {Object} deps.yar - YAR agent runtime (has .run())
   * @param {Object} [deps.config] - YOY config (for LLM evaluation)
   * @param {Function} [deps.onStatus] - Optional status callback for UI
   * @param {Function} [deps.onReplaceStream] - Optional callback to replace stream content
   * @param {string} [deps.dataDir] - Directory for checkpoint persistence
   * @param {string} [deps.repoDir] - Git repo directory for rollback snapshots
   */
  constructor({ yar, config, onStatus, onReplaceStream, dataDir, repoDir } = {}) {
    this.yar = yar;
    this.config = config;
    this._onStatus = onStatus || null;
    this._onReplaceStream = onReplaceStream || null;
    this._dataDir = dataDir || null;
    this._repoDir = repoDir || null;
    this._stats = {
      totalRuns: 0,
      refined: 0,
      totalPasses: 0,
      reflections: 0,
      checkpointsSaved: 0,
      safetyStops: 0,
    };
  }

  /**
   * Run YAR with invisible quality refinement.
   * Same interface as YAR.run() — drop-in replacement.
   */
  async run(params = {}) {
    const userMessage = params.text || params.userMessage || "";
    this._stats.totalRuns++;

    // ── Pre-triage: is this worth evaluating? ───────────────────
    const taskComplexity = preTriage(userMessage);

    // Simple tasks: pass straight through to YAR (zero overhead)
    if (taskComplexity === "simple") {
      return this.yar.run(params);
    }

    // ── Initialize safety guard for this run ───────────────────
    const safety = createSafetyGuard({ repoDir: this._repoDir });
    safety.time.begin();

    // ── Check for resumable checkpoint ─────────────────────────
    const resumable = this._loadResumable(userMessage);

    // ── Complex task path: run -> evaluate -> refine ────────────
    const result = await this.yar.run(params);
    safety.tokens.record("initial", result?.content || "");

    const gate = this._gateInitialResult(result, userMessage);
    if (gate.done) return gate.value;

    const { evaluation, verification } = await this._evaluateContent(
      userMessage,
      result.content,
      gate.level
    );

    const ctx = {
      params,
      userMessage,
      safety,
      resumable,
      level: gate.level,
      result,
      evaluation,
      verification,
      bestContent: result.content,
      bestScore: evaluation.score,
      passes: resumable?.passes || 0,
      originalIssues: resumable?.originalIssues || [...(evaluation.issues || [])],
      gitSnapshotId: null,
      runCheckpointIds: [],
      safetyStopReason: null,
    };

    // Record initial score for convergence tracking
    safety.convergence.record(evaluation.score);

    await this._refineUntilSettled(ctx);
    this._applyFinalRollback(ctx);

    return this._deliverRun(ctx);
  }

  /**
   * Load a resumable checkpoint, if one is fresh enough to be worth resuming.
   * Single owner of the 5-minute freshness window and the "completed" guard.
   */
  _loadResumable(userMessage) {
    if (!this._dataDir) return null;
    const resumable = checkpoint.loadLatest(this._dataDir, userMessage);
    if (!resumable || resumable.completed) return null;
    if (Date.now() - resumable.timestamp >= 5 * 60 * 1000) return null;
    logger.debug(`[RefineLoop] Resuming from checkpoint: pass ${resumable.passes}`);
    return resumable;
  }

  /**
   * Decide whether the initial YAR response should skip the refinement loop.
   * Returns { done: true, value } for a pass-through, or { level } to proceed.
   */
  _gateInitialResult(result, userMessage) {
    if (!result?.content || result.content.trim().length === 0) {
      return { done: true, value: result };
    }

    // [FIX 2026-09-11] Error-shaped responses skip the loop entirely.
    if (isErrorResponse(result.content)) {
      logger.debug("[RefineLoop] Error-shaped response — skipping refinement (death-spiral guard)");
      return { done: true, value: result };
    }

    // Post-triage the actual response
    const level = triage(userMessage, result.content);
    if (level === "skip") {
      return { done: true, value: this._augmentResult(result, { refined: false, passes: 0 }) };
    }
    return { done: false, level };
  }

  /**
   * Evaluate content with the configured detector, then merge objective
   * verification issues into the same evaluation (single scoring owner).
   */
  async _evaluateContent(userMessage, content, level) {
    let evaluation;
    if (level === "llm") {
      this._notifyStatus("evaluating", {});
      evaluation = await llmEvaluate(userMessage, content, { config: this.config });
    } else {
      evaluation = heuristicCheck(userMessage, content);
    }

    // Objective verification (syntax, files, format)
    const verification = verify(content, { dataDir: this._dataDir });
    evaluation.issues = (evaluation.issues || []).concat(verification.issues || []);
    if (!verification.passed) {
      evaluation.passed = false;
      evaluation.score = Math.min(evaluation.score, verification.score);
    }
    return { evaluation, verification };
  }

  /**
   * Drive refine passes until the evaluation passes, the budget stops us,
   * or MAX_REFINE_PASSES is reached.
   */
  async _refineUntilSettled(ctx) {
    while (!ctx.evaluation.passed && ctx.passes < MAX_REFINE_PASSES) {
      const outcome = await this._attemptPass(ctx);
      if (outcome === "stop") break;
    }
  }

  /**
   * One refine pass: budget guard, checkpoint, snapshot, refine, re-evaluate,
   * convergence stop. Returns "stop" | "continue".
   */
  async _attemptPass(ctx) {
    const { safety } = ctx;

    // ── Safety checks before each pass ────────────────────────
    const budgetCheck = safety.check();
    if (budgetCheck.shouldStop) {
      ctx.safetyStopReason = budgetCheck.reason;
      this._stats.safetyStops++;
      logger.debug(`[RefineLoop] Safety stop: ${budgetCheck.reason}`);
      return "stop";
    }

    ctx.passes++;
    this._stats.totalPasses++;
    this._notifyStatus("refining", { pass: ctx.passes, issues: ctx.evaluation.issues.length });

    // Save checkpoint
    this._savePassCheckpoint(ctx);

    // Git snapshot before code-touching refinements
    if (!ctx.gitSnapshotId && this._containsCodeChanges(ctx.result.content)) {
      ctx.gitSnapshotId = safety.git.snapshot("pre-refine-pass-" + ctx.passes);
    }

    const refinementPrompt = buildRefinementPrompt(
      ctx.userMessage,
      ctx.result.content,
      ctx.evaluation,
      ctx.passes
    );

    const refineParams = {
      ...ctx.params,
      text: refinementPrompt,
      attachments: [],
      onStream: null,
      _isRefinement: true,
    };

    try {
      const refinedResult = await this.yar.run(refineParams);
      safety.tokens.record("pass-" + ctx.passes, refinedResult?.content || "");

      // [FIX 2026-09-11] Error returned mid-refinement (failover exhausted):
      // refining on top of an error is guaranteed waste — stop immediately.
      if (isErrorResponse(refinedResult?.content)) {
        logger.warn("[RefineLoop] Refinement pass returned error — stopping loop (death-spiral guard)");
        return "stop";
      }

      if (!refinedResult?.content) return "stop";

      // Re-evaluate
      const refinedEval = await this._evaluateRefined(ctx, refinedResult.content);

      // Track convergence
      const convergenceResult = safety.convergence.record(refinedEval.score);

      if (refinedEval.score > ctx.bestScore) {
        ctx.bestContent = refinedResult.content;
        ctx.bestScore = refinedEval.score;
        ctx.result = { ...ctx.result, content: ctx.bestContent };
      }

      // ── Convergence-based stop ─────────────────────
      if (convergenceResult.shouldStop) {
        ctx.safetyStopReason = "convergence_" + convergenceResult.reason;
        this._stats.safetyStops++;
        logger.debug(`[RefineLoop] Convergence stop: ${convergenceResult.reason} (best=${ctx.bestScore.toFixed(2)})`);
        return "stop";
      }

      ctx.evaluation = refinedEval;
      if (ctx.evaluation.passed) return "stop";
      return "continue";
    } catch (refineErr) {
      logger.debug(`[RefineLoop] Pass ${ctx.passes} failed:`, refineErr.message);
      return "stop";
    }
  }

  /**
   * Re-evaluate a refined draft: detector verdict + objective verification merge.
   */
  async _evaluateRefined(ctx, content) {
    const refinedEval =
      ctx.level === "llm"
        ? await llmEvaluate(ctx.userMessage, content, { config: this.config })
        : heuristicCheck(ctx.userMessage, content);

    // Re-verify
    const refinedVerify = verify(content, { dataDir: this._dataDir });
    refinedEval.issues = (refinedEval.issues || []).concat(refinedVerify.issues || []);
    if (!refinedVerify.passed) {
      refinedEval.passed = false;
      refinedEval.score = Math.min(refinedEval.score, refinedVerify.score);
    }
    return refinedEval;
  }

  /**
   * Persist a per-pass checkpoint and remember its id for cleanup.
   */
  _savePassCheckpoint(ctx) {
    if (!this._dataDir) return;
    const cpId = checkpoint.save(this._dataDir, {
      userMessage: ctx.userMessage,
      passes: ctx.passes,
      originalIssues: ctx.originalIssues,
      bestContent: ctx.bestContent.slice(0, 5000),
      bestScore: ctx.bestScore,
      completed: false,
    });
    if (cpId) {
      ctx.runCheckpointIds.push(cpId);
      this._stats.checkpointsSaved++;
    }
  }

  /**
   * Git rollback check: did refinement break code?
   */
  _applyFinalRollback(ctx) {
    if (!ctx.gitSnapshotId || ctx.passes <= 0) return;
    const finalVerify = verify(ctx.bestContent, { dataDir: this._dataDir });
    if (!finalVerify.passed && finalVerify.score < 0.3) {
      // Code is worse — rollback
      logger.debug("[RefineLoop] Final verification failed — rolling back code changes");
      ctx.safety.git.rollback(ctx.gitSnapshotId);
    }
    ctx.safety.git.release(ctx.gitSnapshotId);
  }

  /**
   * Deliver the run: adopt the best draft, emit stream/status side effects,
   * clear this run's checkpoints, and attach refinement metadata.
   */
  _deliverRun(ctx) {
    let result = ctx.result;

    // ── Stream replacement: update the chat bubble if refined ──
    if (ctx.passes > 0 && ctx.bestContent !== result.content) {
      result = { ...result, content: ctx.bestContent };
    }

    if (ctx.passes > 0) {
      this._stats.refined++;
      this._replaceStreamContent(ctx);
      this._reflectOnRun(ctx);
      this._clearRunCheckpoints(ctx);

      this._notifyStatus("delivered", {
        passes: ctx.passes,
        score: ctx.bestScore,
        refined: true,
        safetyStop: ctx.safetyStopReason,
        tokens: ctx.safety.tokens.summary(),
        timeMs: ctx.safety.time.elapsed(),
      });
    }

    return this._augmentResult(result, {
      refined: ctx.passes > 0,
      passes: ctx.passes,
      qualityScore: ctx.bestScore,
      verificationIssues: ctx.verification.issues.length,
      safetyStop: ctx.safetyStopReason,
      tokenUsage: ctx.safety.tokens.summary(),
      elapsedMs: ctx.safety.time.elapsed(),
    });
  }

  /**
   * Push the refined content into the live chat bubble, if a callback exists.
   */
  _replaceStreamContent(ctx) {
    if (!this._onReplaceStream || !ctx.bestContent) return;
    try {
      this._onReplaceStream({
        content: ctx.bestContent,
        passes: ctx.passes,
        score: ctx.bestScore,
        refined: true,
        safetyStop: ctx.safetyStopReason,
      });
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  }

  /**
   * Reflection: learn from what went wrong.
   */
  _reflectOnRun(ctx) {
    if (!this._dataDir || ctx.originalIssues.length === 0) return;
    try {
      reflection.reflect(this._dataDir, {
        userMessage: ctx.userMessage,
        originalIssues: ctx.originalIssues,
        refinedIssues: ctx.evaluation.issues || [],
        passes: ctx.passes,
        scoreImprovement: ctx.bestScore - ctx.evaluation.score,
        safetyStop: ctx.safetyStopReason,
      });
      this._stats.reflections++;
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  }

  /**
   * Clear checkpoints (loop complete) — including the ones THIS run wrote.
   * checkpoint.save() mints a fresh id per pass, so leaving them behind made
   * a repeat of the same user message load a stale checkpoint with
   * passes === MAX_REFINE_PASSES and silently skip refinement entirely.
   */
  _clearRunCheckpoints(ctx) {
    if (!this._dataDir) return;
    for (const cpId of ctx.runCheckpointIds) checkpoint.clear(this._dataDir, cpId);
    if (ctx.resumable && ctx.resumable.id) {
      checkpoint.clear(this._dataDir, ctx.resumable.id);
    }
  }


  /**
   * Detect if content contains code changes (file writes, patches).
   */
  _containsCodeChanges(content) {
    if (!content) return false;
    return /```(js|javascript|typescript|python|html|css|json|bash|shell)/i.test(content)
      || /\b(save_file|write_file|fs\.write|shell_exec|cp |mv |mkdir)\b/i.test(content)
      || /\b(patch|commit|merge|PR)\b/i.test(content);
  }

  /**
   * Get reflection lessons for system prompt injection.
   */
  getLessons() {
    if (!this._dataDir) return "";
    try {
      return reflection.buildLessonsPrompt(this._dataDir);
    } catch (_) {
      return "";
    }
  }

  /**
   * Get all active checkpoints (for UI "resume" prompt).
   */
  getActiveCheckpoints() {
    if (!this._dataDir) return [];
    try {
      return checkpoint.listActive(this._dataDir);
    } catch (_) {
      return [];
    }
  }

  /**
   * Get accumulated stats.
   */
  getStats() {
    return { ...this._stats };
  }

  // ── Internal ────────────────────────────────────────────────────

  _notifyStatus(stage, data) {
    if (this._onStatus) {
      try {
        this._onStatus({ stage, ...data });
      } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
    }
  }

  _augmentResult(result, meta) {
    if (!result) return result;
    return {
      ...result,
      _refinementMeta: meta,
    };
  }
}

module.exports = RefineLoop;
