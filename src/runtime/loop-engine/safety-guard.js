/**
 * YOY Safety Guard — Production Safety for Refinement Loops (Phase 4)
 *
 * Three safety layers:
 * 1. Token Budget — track tokens consumed, stop if over budget
 * 2. Convergence Detector — detect diminishing returns + score oscillation
 * 3. Git Rollback — snapshot before code changes, rollback on failure
 *
 * These ensure the loop NEVER runs away, NEVER wastes tokens,
 * and NEVER leaves the codebase in a broken state.
 */



const fs = require("fs");
const path = require("path");
const logger = require('../logger.js');
const { execSync } = require("child_process");

// ── Defaults ─────────────────────────────────────────────────────

const DEFAULTS = {
  maxTokensPerRun: 50000,       // ~50K tokens max per refinement cycle
  maxTimePerRun: 1800000,       // [W1217] 30 min ceiling — was 45s wall clock, which killed
                                // legitimate long refinement runs (Boss 2026-12-17: minimal
                                // intervention — only a genuinely dead run may be stopped)
  minImprovementDelta: 0.05,    // Need 5% improvement to continue
  oscillationWindow: 3,         // Check last 3 scores for oscillation
  rollbackOnBreak: true,        // Git rollback if code breaks
};

// ── Token Budget Tracker ─────────────────────────────────────────

class TokenBudget {
  constructor(maxTokens = DEFAULTS.maxTokensPerRun) {
    this.max = maxTokens;
    this.used = 0;
    this.breakdown = [];
  }

  /**
   * Record tokens consumed by a refinement pass.
   * Estimates tokens as ~4 chars per token if exact count unavailable.
   */
  record(label, content, exactTokens) {
    const tokens = exactTokens || Math.ceil((content || "").length / 4);
    this.used += tokens;
    this.breakdown.push({ label, tokens, cumulative: this.used });
    return this.used;
  }

  remaining() {
    return Math.max(0, this.max - this.used);
  }

  isExhausted() {
    return this.used >= this.max;
  }

  summary() {
    return { used: this.used, max: this.max, remaining: this.remaining(), exhausted: this.isExhausted() };
  }
}

// ── Convergence Detector ─────────────────────────────────────────

class ConvergenceTracker {
  constructor(options = {}) {
    this.minDelta = options.minDelta || DEFAULTS.minImprovementDelta;
    this.window = options.window || DEFAULTS.oscillationWindow;
    this.scores = [];
    this.bestScore = 0;
    this.stagnationCount = 0;
  }

  /**
   * Record a new score from a refinement pass.
   * Returns: { converged, reason, shouldStop }
   */
  record(score) {
    this.scores.push(score);

    const prevBest = this.bestScore;
    if (score > this.bestScore) {
      this.bestScore = score;
    }

    // Improvement delta
    const delta = score - prevBest;
    if (delta < this.minDelta && this.scores.length > 1) {
      this.stagnationCount++;
    } else {
      this.stagnationCount = 0;
    }

    // Check stagnation (2+ passes with no meaningful improvement)
    if (this.stagnationCount >= 2) {
      return { converged: true, reason: "stagnation", shouldStop: true, delta, bestScore: this.bestScore };
    }

    // Check oscillation (score going up and down without progress)
    if (this.scores.length >= this.window) {
      const recent = this.scores.slice(-this.window);
      let oscillations = 0;
      for (let i = 1; i < recent.length; i++) {
        const diff = recent[i] - recent[i - 1];
        const prevDiff = i >= 2 ? recent[i - 1] - recent[i - 2] : 0;
        if (diff * prevDiff < 0) oscillations++; // direction changed
      }
      // A single direction reversal needs only one alternating pair. Because the i=1
      // iteration always has prevDiff=0, the MAX attainable oscillation count in a
      // window is window-2 — so `>= window-1` was unsatisfiable for every window
      // (a dead safety branch). Require >= max(1, window-2) instead.
      if (oscillations >= Math.max(1, this.window - 2)) {
        return { converged: true, reason: "oscillation", shouldStop: true, delta, bestScore: this.bestScore };
      }
    }

    // Check near-perfect score (0.9+)
    if (score >= 0.9) {
      return { converged: true, reason: "threshold", shouldStop: true, delta, bestScore: this.bestScore };
    }

    return { converged: false, reason: null, shouldStop: false, delta, bestScore: this.bestScore };
  }

  getHistory() {
    return [...this.scores];
  }
}

// ── Git Rollback Manager ─────────────────────────────────────────

class GitRollback {
  constructor(repoDir = null) {
    this.repoDir = repoDir || process.cwd();
    this.snapshots = [];
    this.enabled = DEFAULTS.rollbackOnBreak;
  }

  /**
   * Check if we're in a git repo.
   */
  isGitRepo() {
    try {
      execSync("git rev-parse --is-inside-work-tree", { cwd: this.repoDir, stdio: "pipe", windowsHide: true });
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Create a snapshot of current git state (stashed, not committed).
   * Returns a snapshot ID that can be used for rollback.
   */
  snapshot(label = "pre-refine") {
    if (!this.enabled || !this.isGitRepo()) return null;

    const id = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      // Get current diff (uncommitted changes)
      const diff = execSync("git diff HEAD", { cwd: this.repoDir, encoding: "utf8", maxBuffer: 1024 * 1024 * 10 , windowsHide: true });
      const hash = execSync("git rev-parse HEAD", { cwd: this.repoDir, encoding: "utf8", windowsHide: true }).trim();

      // Capture the stash commit SHA. Previously the output of `git stash create`
      // was discarded (stdio:"pipe"), so a snapshot taken over a dirty working
      // tree could never actually restore those edits.
      let stashSha = null;
      if (diff.length > 0) {
        stashSha = execSync(`git stash create`, { cwd: this.repoDir, encoding: "utf8", windowsHide: true }).trim() || null;
      }

      this.snapshots.push({ id, label, hash, stashSha, diffLength: diff.length, timestamp: Date.now() });

      return id;
    } catch (e) {
      logger.debug(`[SafetyGuard] Snapshot failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Rollback to the git state at the given snapshot.
   */
  rollback(snapshotId) {
    if (!this.enabled) return false;

    const snap = this.snapshots.find((s) => s.id === snapshotId);
    if (!snap) return false;

    // Only ever pass a real commit SHA to the shell.
    if (!/^[0-9a-f]{7,40}$/.test(String(snap.hash || ""))) {
      this._log(`Rollback aborted: snapshot ${snapshotId} has no valid commit hash`);
      return false;
    }

    try {
      // Restore tracked files to the snapshot commit. The previous implementation
      // ran `git checkout -- .`, which only reverts the working tree to the CURRENT
      // index and never used snap.hash, so it reported success while restoring
      // nothing once changes had been committed.
      execSync(`git checkout ${snap.hash} -- .`, { cwd: this.repoDir, stdio: "pipe", windowsHide: true });
      this._log(`Rolled back to snapshot ${snapshotId} (${snap.label} @ ${snap.hash})`);
      return true;
    } catch (e) {
      logger.debug(`[SafetyGuard] Rollback failed: ${e.message}`);
      return false;
    }
  }

  /**
   * Release a snapshot (no longer needed — refinement succeeded).
   */
  release(snapshotId) {
    const idx = this.snapshots.findIndex((s) => s.id === snapshotId);
    if (idx >= 0) {
      this.snapshots.splice(idx, 1);
    }
  }

  _log(msg) {
    logger.debug(`[SafetyGuard] ${msg}`);
  }

  getSnapshots() {
    return [...this.snapshots];
  }
}

// ── Time Budget ──────────────────────────────────────────────────

class TimeBudget {
  constructor(maxMs = DEFAULTS.maxTimePerRun) {
    this.max = maxMs;
    this.start = null;
  }

  begin() {
    this.start = Date.now();
  }

  elapsed() {
    return this.start ? Date.now() - this.start : 0;
  }

  remaining() {
    return Math.max(0, this.max - this.elapsed());
  }

  isExpired() {
    return this.elapsed() >= this.max;
  }
}

// ── Factory ──────────────────────────────────────────────────────

function createSafetyGuard(options = {}) {
  const config = { ...DEFAULTS, ...options };

  return {
    tokens: new TokenBudget(config.maxTokensPerRun),
    convergence: new ConvergenceTracker({
      minDelta: config.minImprovementDelta,
      window: config.oscillationWindow,
    }),
    git: new GitRollback(config.repoDir),
    time: new TimeBudget(config.maxTimePerRun),
    config,

    /**
     * Combined safety check — should we stop refining?
     * Returns: { shouldStop, reason, details }
     */
    check() {
      if (this.tokens.isExhausted()) {
        return { shouldStop: true, reason: "token_budget_exhausted", details: this.tokens.summary() };
      }
      if (this.time.isExpired()) {
        return { shouldStop: true, reason: "time_budget_expired", details: { elapsed: this.time.elapsed(), max: this.time.max } };
      }
      return { shouldStop: false, reason: null, details: null };
    },

    /**
     * Reset all budgets for a new run.
     */
    reset() {
      this.tokens = new TokenBudget(this.config.maxTokensPerRun);
      this.convergence = new ConvergenceTracker({
        minDelta: this.config.minImprovementDelta,
        window: this.config.oscillationWindow,
      });
      this.time = new TimeBudget(this.config.maxTimePerRun);
    },

    /**
     * Get a summary of all safety metrics.
     */
    summary() {
      return {
        tokens: this.tokens.summary(),
        time: { elapsed: this.time.elapsed(), max: this.time.max, remaining: this.time.remaining() },
        convergence: {
          scores: this.convergence.getHistory(),
          bestScore: this.convergence.bestScore,
          stagnation: this.convergence.stagnationCount,
        },
        gitSnapshots: this.git.getSnapshots().length,
      };
    },
  };
}

module.exports = {
  TokenBudget,
  ConvergenceTracker,
  GitRollback,
  TimeBudget,
  createSafetyGuard,
 };
