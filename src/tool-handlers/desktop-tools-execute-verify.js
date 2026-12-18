/**
 * Desktop Tools — _executeWithVerify zone (execute + retry + modal dismissal).
 *
 * [AME u259 seam-1] Byte-verbatim lift from desktop-tools.js.
 * Zone: 111 lines / 4338 bytes — body unmodified.
 * Amendment (debt row L282, 2026-11-19): the retry-with-offset leg moved
 * verbatim to single owner _evRetryWithOffset at file tail (CC37 -> pass);
 * loop gains only the 3-line call. Zone measurements above are historical.
 *
 * Bootstrap mirrored verbatim from host module scope:
 *   - logger (require/fallback bootstrap)
 * The zone keeps its own lazy win-modal-guard require; because this part lives
 * in the same directory as the host, that relative specifier resolves
 * identically. No shelling out occurs in this zone.
 * Prototype siblings (_abortSignal, _actionVerifier, _execPS, _recordRecipeStep)
 * resolve at runtime on the shared ToolExecutor prototype — legal cross-part access.
 */

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
}

/**
 * Register the _executeWithVerify zone on ToolExecutor.
 * @param {Function} ToolExecutor
 */
function applyDesktopToolsExecuteVerify(ToolExecutor) {
  ToolExecutor.prototype._executeWithVerify = async function (action, executeFn, retryFn) {
    // If verifier not available, just execute normally
    if (!this._actionVerifier) {
      return await executeFn();
    }

    const maxRetries = 2;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      // User abort must stop further UI actions immediately — never emit new side effects
      // (clicks / key presses / scrolls) after cancel. Check before every attempt.
      if (this._abortSignal?.aborted) {
        this._actionVerifier.reset();
        return { success: false, aborted: true, error: "Task stopped by user." };
      }

      // 1. Capture before
      await this._actionVerifier.captureBefore(action);

      // 2. Execute action
      const result = await executeFn();

      // 3. If action failed/blocked, return immediately
      if (!result.success) {
        this._actionVerifier.reset();
        return result;
      }

      // 4. Capture after + verify
      await this._actionVerifier.captureAfter();
      const verifyResult = await this._actionVerifier.verify();

      // 5. If change detected or no retries left, return result
      if (verifyResult.changed || !verifyResult.shouldRetry) {
        this._actionVerifier.reset();
        // P2 Action Recipes: record only VERIFIED-effective actions
        if (verifyResult.changed) this._recordRecipeStep?.(action);
        if (!verifyResult.changed && attempt > 0) {
          // Append verification note to result
          result.message =
            (result.message || "Action completed") + ` (verification: no screen change after ${attempt + 1} attempts)`;
        }
        return result;
      }

      // 6. Retry with offset — single owner: _evRetryWithOffset (debt row L282)
      if (action.x !== undefined && action.y !== undefined) {
        return _evRetryWithOffset(this, action, retryFn, attempt, maxRetries);
      }

      // No coords to retry with — just return
      this._actionVerifier.reset();
      return result;
    }

    // Shouldn't reach here, but safety net
    this._actionVerifier.reset();
    return await executeFn();
  };
}

/**
 * Single owner (debt row L282, 2026-11-19): the retry-with-offset leg of
 * _executeWithVerify, verbatim-relocated from the loop body. Takes the
 * executor instance explicitly (module-scope, no prototype surface change);
 * _actionVerifier/_execPS resolve at runtime exactly as before.
 * Modal-guard require stays lazy INSIDE this helper, so r161 G4's exact
 * specifier list (measured at apply-time) is unchanged.
 */
async function _evRetryWithOffset(exec, action, retryFn, attempt, maxRetries) {
  // P0 modal-guard (uia-x technique): a click that "succeeded" but
  // verified as no-change on Windows is very often a modal dialog
  // (save prompt / error box) that ate the input. Best-effort graceful
  // dismiss BEFORE the retry — never throws, never blocks the retry.
  // Credential/login modals are skipped inside the guard (safety).
  if (attempt > 0 && process.platform === "win32" && exec._execPS) {
    try {
      const { tryDismissModal } = require("../tools/win-modal-guard");
      const modal = await tryDismissModal((ps) => exec._execPS(ps));
      if (modal.action === "closed") {
        logger.debug(`[VerifyLoop] Blocking modal dismissed: "${modal.title}"`);
      } else if (modal.action === "skip") {
        logger.warn(`[VerifyLoop] Modal needs USER decision (credentials): "${modal.title}"`);
      }
    } catch (e) {
      // modal-guard is advisory — retry proceeds regardless, but the
      // miss is logged (silent-catch ratchet, W50).
      logger.debug("[VerifyLoop] modal-guard dismiss skipped:", e.message);
    }
  }
  const offset = exec._actionVerifier.getRetryOffset(action.x, action.y);
  logger.debug(`[VerifyLoop] Retry ${attempt + 1}/${maxRetries} — offset click at (${offset.x}, ${offset.y})`);

  // Update action coords for retry
  const origX = action.x;
  const origY = action.y;
  action.x = offset.x;
  action.y = offset.y;

  // Execute retry
  const retryResult = await retryFn(offset.x, offset.y);

  // Restore original coords
  action.x = origX;
  action.y = origY;

  if (!retryResult.success) {
    exec._actionVerifier.reset();
    return retryResult;
  }

  // Quick verify on retry
  await exec._actionVerifier.captureAfter();
  const retryVerify = await exec._actionVerifier.verify();

  exec._actionVerifier.reset();

  if (!retryVerify.changed) {
    retryResult.message =
      (retryResult.message || "Action completed") +
      ` (verification: no screen change detected after ${attempt + 2} attempts)`;
  }
  return retryResult;
}

module.exports = { applyDesktopToolsExecuteVerify };
