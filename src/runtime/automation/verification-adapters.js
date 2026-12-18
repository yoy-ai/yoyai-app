/**
 * verification-adapters.js — W2: wire real verification + failure memory into the orchestrator.
 * ─────────────────────────────────────────────────────────────────────────────
 * W2 of the Unified Automation Orchestrator plan
 * (see reports/YOY-Automation-Stack-Unified-Review-2026-09-25).
 *
 * WHY THIS EXISTS
 * W1 shipped the ladder skeleton with pluggable `verifier` / `classifier` /
 * `onSuccess` hooks but no real implementations. Until those hooks are wired:
 *   G9 — rungs 4–6 (browser/a11y/vision) self-report success with no
 *        independent check, so a false success still looks like success.
 *   P3a gap — failures escalate up the ladder but are never ingested into
 *        failure-patterns, so the same mistake repeats run after run.
 *
 * WHAT THIS IS
 * One factory, `wireVerification(orchestrator, deps)`, that attaches:
 *   1. verifier     — ActionVerifier-driven screenshot gate for rungs flagged
 *                     needsVerification (browser/a11y/vision). Falls back to
 *                     the request's own `verify()` when screenshots are not
 *                     available, and to trust when neither exists.
 *   2. classifier   — failure-patterns.ingestPacket() on every failed/error/
 *                     unverified attempt, so escalations leave a memory.
 *   3. onSuccess    — failure-patterns.markRecovered() so a later success on
 *                     the same tool+arg-shape marks past failures recovered.
 *
 * DESIGN RULES
 *   - Never throws. Every adapter catches its own errors: verification is a
 *     safety net, not a new failure source (orchestrator enforces this too).
 *   - Fail-open on verification ONLY when there is nothing to verify with:
 *     no screenshots → request.verify() → verified:true. A missing verifier
 *     must not block a working rung; a NEGATIVE verifier result must always
 *     block it.
 *   - Desktop-screenshot verification is opt-in via deps.takeScreenshot —
 *     environments without a screen (CI, headless, tests) get the request
 *     verifier path, never a crash.
 *
 * License: YOY Proprietary
 */

const failurePatterns = require("../../tools/failure-patterns.js");

// ── Bounded warn-once budget for adapter failures ─────────────────────
// WHY: every catch below guards a side-channel (screenshot gate, failure-pattern
// ingest) and reported ONLY through log(), which no-ops unless a logger with
// debug() is injected. In production that made "advisory healthy" and "advisory
// dead" identical: no screenshots ever used as proof, no failures ever learned,
// both silent. Bounded so a hot per-rung loop cannot flood the console.
const _VA_WARN_CAP = 8;
const _vaWarned = new Set();

/** Mark `code` as warned; true only the first time (cap-bounded). */
function _vaFirst(code) {
  if (_vaWarned.has(code) || _vaWarned.size >= _VA_WARN_CAP) return false;
  _vaWarned.add(code);
  return true;
}

/** Error tag — code/name only. Never err.message (paths + user content). */
function _vaTag(err) {
  if (!err || typeof err !== "object") return typeof err;
  return err.code || err.name || "Error";
}

/** Prefix every log line so wiring issues are traceable. */
function log(logger, msg) {
  if (logger && typeof logger.debug === "function") {
    logger.debug(`[VerificationAdapters] ${msg}`);
  }
}

/**
 * Build the verifier function the orchestrator calls after any rung flagged
 * needsVerification succeeds.
 *
 * Resolution order per call:
 *   1. ActionVerifier screenshot pair (needs deps.verifier + takeScreenshot)
 *   2. request.verify(ctx) — the caller's own check (async allowed)
 *   3. { verified: true } — nothing available to disprove the result
 *
 * @param {object} deps
 * @param {object}   [deps.verifier]       ActionVerifier instance
 * @param {Function} [deps.takeScreenshot] async () => { path }
 * @param {object}   [deps.logger]
 */
function makeVerifier(deps = {}) {
  const actionVerifier = deps.verifier || null;
  const logger = deps.logger || null;

  return async function orchestratorVerify(ctx) {
    const request = ctx?.request ? ctx.request : {};

    // ── Path 1: screenshot gate ──
    if (actionVerifier && typeof deps.takeScreenshot === "function") {
      try {
        const before = await actionVerifier.captureBefore({
          type: request.action || "automation",
          target: request.target,
        });
        if (before?.captured) {
          const after = await actionVerifier.captureAfter();
          const verdict = await actionVerifier.verify();
          actionVerifier.reset();
          if (verdict && verdict.changed === false) {
            log(logger, `screenshot gate: no change (${verdict.changePercent}%)`);
            return { verified: false, reason: `no screen change detected (${verdict.changePercent}% pixels)` };
          }
          return { verified: true, source: "screenshots", changePercent: verdict ? verdict.changePercent : null };
        }
        // Before-capture failed → fall through to request.verify
        log(logger, "screenshot capture unavailable — falling back to request verifier");
      } catch (e) {
        // [W1109] Was debug-only -> invisible in production. A screenshot gate that
        // fails open silently means screenshots are never used as proof of success.
        if (_vaFirst("screenshot_gate")) {
          console.warn(`[VerificationAdapters] screenshot gate error (fail-open to next check): ${_vaTag(e)}`);
        }
        log(logger, `screenshot gate error (fail-open to next check): ${_vaTag(e)}`);
        actionVerifier.reset();
      }
    }

    // ── Path 2: caller-supplied verify() ──
    if (typeof request.verify === "function") {
      try {
        const verdict = await request.verify(ctx);
        if (verdict && verdict.verified === false) {
          return { verified: false, reason: verdict.reason || "request.verify() rejected the result" };
        }
        return { verified: true, source: "request" };
      } catch (e) {
        return { verified: false, reason: `request.verify() threw: ${e.message}` };
      }
    }

    // ── Path 3: nothing to verify with — trust the rung ──
    log(logger, "no verification dependency available — trusting rung result");
    return { verified: true, source: "trust" };
  };
}

/**
 * Build the classifier the orchestrator calls on every non-success attempt.
 * Ingests into failure-patterns so repeated escalations become retrievable
 * knowledge (search_failures tool reads the same store).
 */
function makeClassifier(opts = {}) {
  const logger = opts.logger || null;
  return function classifyFailure(ctx) {
    // Defensive: classifier must never throw, even on a null packet
    // (orchestrator also guards this, but the adapter must hold on its own).
    try {
      const { rung, status, reason } = ctx && typeof ctx === "object" ? ctx : {};
      failurePatterns.ingestPacket({
        toolName: `orchestrator/${rung?.key ? rung.key : "unknown"}`,
        error: reason || status || "unspecified failure",
        args: { status, rung: rung?.key },
        failCode: `orchestrator.${status}`,
        ts: new Date().toISOString(),
      });
      log(logger, `ingested failure pattern: rung=${rung?.key} status=${status}`);
    } catch (e) {
      // [W1109] Same class as above: debug-only. A dead pattern store means the
      // ladder never learns from escalations, and it looked exactly like healthy.
      if (_vaFirst("failure_ingest")) {
        console.warn(`[VerificationAdapters] failure-pattern ingest failed (non-fatal): ${_vaTag(e)}`);
      }
      log(logger, `ingest failed (non-fatal): ${_vaTag(e)}`);
    }
  };
}

/**
 * Build the success hook: mark matching past failures as recovered.
 */
function makeOnSuccess(opts = {}) {
  const logger = opts.logger || null;
  return async function onSuccessHook(ctx) {
    // Defensive: never throw on a null packet.
    try {
      const { rung, request, elapsedMs } = ctx && typeof ctx === "object" ? ctx : {};
      const toolName = `orchestrator/${rung?.key ? rung.key : "unknown"}`;
      const marked = failurePatterns.markRecovered(toolName, request);
      if (marked > 0) {
        log(logger, `marked ${marked} past failure pattern(s) recovered via ${toolName} (${elapsedMs}ms)`);
      }
      return { marked };
    } catch (e) {
      log(logger, `markRecovered failed (non-fatal): ${e.message}`);
      return { marked: 0 };
    }
  };
}

/**
 * Wire all three adapters onto an orchestrator instance. Chainable.
 *
 * @param {AutomationOrchestrator} orchestrator
 * @param {object} [deps]
 *   verifier, takeScreenshot, logger — for the screenshot gate
 *   {Function|object} [deps.requestVerifierFallback] — reserved, unused now
 * @returns {AutomationOrchestrator} the same instance (chainable)
 */
function wireVerification(orchestrator, deps = {}) {
  if (!orchestrator) throw new TypeError("[VerificationAdapters] wireVerification: orchestrator required");
  if (typeof orchestrator.setVerifier !== "function") {
    throw new TypeError("[VerificationAdapters] orchestrator has no setVerifier() — W2 setters missing");
  }

  orchestrator
    .setVerifier(makeVerifier(deps))
    .setClassifier(makeClassifier({ logger: deps.logger }))
    .setOnSuccess(makeOnSuccess({ logger: deps.logger }));

  log(deps.logger, "wired: verifier(screenshots→request→trust) + classifier(ingest) + onSuccess(recovered)");
  return orchestrator;
}

module.exports = {
  wireVerification,
  makeVerifier,
  makeClassifier,
  makeOnSuccess,
  // Exposed for tests / specialised profiles
  
};
