/**
 * orchestrator-adapters.js — W2: wire real subsystems into AutomationOrchestrator.
 * ─────────────────────────────────────────────────────────────────────────────
 * W1 shipped the ladder skeleton with three loose hooks:
 *   verifier   — consulted after a rung claims success (needsVerification only)
 *   classifier — advisory, called on every failed/error/unverified attempt
 *   onSuccess  — recipe write-back after a verified success
 *
 * This module provides adapters so wiring is one call instead of glue code at
 * every call site:
 *   - ActionVerifier (screenshot diff)  -> verifier contract {verified, reason}
 *   - failure-patterns.ingestPacket     -> classifier (failed attempts)
 *   - failure-patterns.markRecovered    -> onSuccess (the rung finally worked)
 *   - withBeforeCapture()               -> wraps a rung handler so the
 *     "before" screenshot exists before the rung runs (the verifier adapter
 *     handles the "after" side).
 *
 * Design rules (inherited from W1):
 *   - adapters never throw into the orchestrator (advisory subsystems must
 *     not turn a success into a failure);
 *   - every dependency is injectable for tests;
 *   - requiring this module performs no disk I/O.
 *
 * License: YOY Proprietary
 */

"use strict";

const failurePatterns = require("../../tools/failure-patterns.js");

/**
 * Report an advisory error that was swallowed on purpose.
 * WHY: four catches below only *looked* defensive — with no logger injected they
 * were silent, so "advisory healthy" and "advisory dead" were indistinguishable
 * (no failures ever ingested, no recovery ever recorded). Never throws, never
 * rethrows: adapters still cannot fail a run.
 */
function logSwallowed(logger, what, err) {
  const tag = err && typeof err === "object" ? err.code || err.name || "Error" : typeof err;
  const line = `[OrchestratorAdapters] ${what}: ${tag}`;
  if (logger && typeof logger.debug === "function") logger.debug(line);
  else console.warn(line);
}

/**
 * Map an ActionVerifier.verify() result onto the orchestrator verdict contract.
 * ActionVerifier deliberately reports changed:true when it CANNOT verify
 * (missing screenshots, comparison error) — "assume success". Only an explicit
 * changed:false means "the screen did not change, do not trust the rung".
 */
function toVerdict(verifyResult) {
  if (!verifyResult || typeof verifyResult !== "object") {
    return { verified: true, reason: "verifier returned no result — assuming success" };
  }
  if (verifyResult.changed === false) {
    const pct = Number.isFinite(verifyResult.changePercent)
      ? ` (${verifyResult.changePercent.toFixed(2)}% pixels changed)`
      : "";
    return { verified: false, reason: `verification found no screen change${pct}` };
  }
  return {
    verified: true,
    reason:
      verifyResult.reason ||
      (Number.isFinite(verifyResult.changePercent)
        ? `screen changed ${verifyResult.changePercent.toFixed(2)}%`
        : "verifier assumed change"),
  };
}

/**
 * Build the orchestrator `verifier` hook from an ActionVerifier instance.
 * Captures the "after" screenshot then verifies. The "before" screenshot is
 * the handler's job — see withBeforeCapture().
 *
 * @param {object} actionVerifier ActionVerifier-like { captureAfter, verify }
 * @returns {Function} async (ctx) => {verified, reason}
 */
function createVerifierAdapter(actionVerifier) {
  if (
    !actionVerifier ||
    typeof actionVerifier.captureAfter !== "function" ||
    typeof actionVerifier.verify !== "function"
  ) {
    throw new TypeError("[orchestrator-adapters] createVerifierAdapter expects an ActionVerifier-like object");
  }
  return async function verifier(ctx) {
    const delayMs = Number.isFinite(ctx?.request?.verifyDelayMs) ? ctx.request.verifyDelayMs : undefined;
    await actionVerifier.captureAfter(delayMs);
    const result = await actionVerifier.verify();
    return toVerdict(result);
  };
}

/** Statuses that represent a real failure worth remembering. */
const FAILURE_STATUSES = new Set(["error", "failed", "unverified"]);

/** Tool-name prefix used for rung-attempt patterns in the failure store. */
const RUNG_TOOL_PREFIX = "automation:rung:";

/**
 * Build the orchestrator `classifier` hook: ingest failed rung attempts into
 * failure-patterns so repeat offenders become searchable knowledge.
 *
 * @param {object} [deps]
 * @param {Function} [deps.ingest] defaults to failurePatterns.ingestPacket
 * @returns {Function} ({rung, status, reason}) => void
 */
function createClassifierAdapter(deps = {}) {
  const ingest = typeof deps.ingest === "function" ? deps.ingest : failurePatterns.ingestPacket;
  const logger = deps.logger || null;
  return function classifier({ rung, status, reason }) {
    if (!rung || !rung.key) return;
    if (!FAILURE_STATUSES.has(status)) return; // ok / unavailable are not failures
    try {
      ingest({
        toolName: `${RUNG_TOOL_PREFIX}${rung.key}`,
        error: reason || status,
        failCode: status,
        args: { rungId: rung.id, rungLabel: rung.label },
        ts: new Date().toISOString(),
      });
    } catch (err) {
      // classifier is advisory only — never break the promotion path
      logSwallowed(logger, "failure-pattern ingest failed (advisory)", err);
    }
  };
}

/**
 * Build the orchestrator `onSuccess` hook: mark matching failure patterns as
 * recovered (a rung that used to fail now works = gold), then hand off to an
 * optional user-provided recipe hook.
 *
 * @param {object} [deps]
 * @param {Function} [deps.markRecovered] defaults to failurePatterns.markRecovered
 * @param {Function} [deps.onSuccess] optional extra hook ({rung, request}) => {}
 * @returns {Function} async ({rung, request, output, elapsedMs}) => void
 */
function createSuccessAdapter(deps = {}) {
  const markRecovered = typeof deps.markRecovered === "function" ? deps.markRecovered : failurePatterns.markRecovered;
  const extra = typeof deps.onSuccess === "function" ? deps.onSuccess : null;
  const logger = deps.logger || null;
  return async function successHook({ rung, request, output, elapsedMs }) {
    if (rung && rung.key) {
      try {
        markRecovered(`${RUNG_TOOL_PREFIX}${rung.key}`, request || {});
      } catch (err) {
        // recovery bookkeeping is best-effort
        logSwallowed(logger, "markRecovered failed (best-effort)", err);
      }
    }
    if (extra) {
      try {
        await extra({ rung, request, output, elapsedMs });
      } catch (err) {
        // same — never turn a success into a failure
        logSwallowed(logger, "extra onSuccess hook failed (best-effort)", err);
      }
    }
  };
}

/**
 * Wrap a rung handler so the ActionVerifier "before" screenshot is captured
 * before the rung executes. The verifier adapter captures the "after" side.
 * A capture failure never blocks the rung itself.
 *
 * @param {Function} handler async (request, ctx) => result
 * @param {object} actionVerifier ActionVerifier-like { captureBefore }
 * @param {object} [logger] logger with debug() — receives the swallowed error
 * @returns {Function} wrapped handler
 */
function withBeforeCapture(handler, actionVerifier, logger = null) {
  if (typeof handler !== "function") return handler;
  if (!actionVerifier || typeof actionVerifier.captureBefore !== "function") return handler;
  return async function wrapped(request, ctx) {
    try {
      await actionVerifier.captureBefore({ type: request?.action || "automation" });
    } catch (err) {
      // a failed "before" capture degrades verification to assume-success
      logSwallowed(logger, '"before" screenshot capture failed (fail-open)', err);
    }
    return handler(request, ctx);
  };
}

/**
 * One-call wiring: build an orchestrator with W2 adapters attached and return
 * it together with a `wrap()` helper for handler registration.
 *
 * @param {object} [deps]
 * @param {object} [deps.actionVerifier]  ActionVerifier instance (enables screenshot verification)
 * @param {Function} [deps.ingest]        override failure-patterns ingest (tests)
 * @param {Function} [deps.markRecovered] override failure-patterns recovery (tests)
 * @param {Function} [deps.onSuccess]     extra recipe hook after a verified success
 * @param {Function|object} [deps.judge]  goal-level completion judge (see completion-judge-adapter.js)
 * @param {object} [deps.logger]          logger with debug()
 * @param {object} [deps.metrics]         metrics with record()
 * @returns {{orchestrator: object, wrap: Function}}
 */
function createWiredOrchestrator(deps = {}) {
  const { AutomationOrchestrator } = require("./orchestrator.js");
  const actionVerifier = deps.actionVerifier || null;

  const orchestrator = new AutomationOrchestrator({
    verifier: actionVerifier ? createVerifierAdapter(actionVerifier) : undefined,
    classifier: createClassifierAdapter({ ingest: deps.ingest, logger: deps.logger }),
    onSuccess: createSuccessAdapter({
      markRecovered: deps.markRecovered,
      onSuccess: deps.onSuccess,
      logger: deps.logger,
    }),
    judge: deps.judge,
    logger: deps.logger,
    metrics: deps.metrics,
  });

  return {
    orchestrator,
    wrap(handler) {
      return withBeforeCapture(handler, actionVerifier, deps.logger);
    },
  };
}

module.exports = {
  RUNG_TOOL_PREFIX,
  toVerdict,
  createVerifierAdapter,
  createClassifierAdapter,
  createSuccessAdapter,
  withBeforeCapture,
  createWiredOrchestrator,
};
