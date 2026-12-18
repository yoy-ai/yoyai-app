/**
 * YOY Developer: Deep Task Cap Watch
 *
 * Launch Bible §4 says a single Deep Task may run at most `maxTaskDurationMs`
 * (20 min) or `maxActionsPerTask` (150) actions. §5 says the product must
 * NEVER go silent about it.
 *
 * W150 — THE GAP THIS CLOSES
 *
 * The cap rule itself was already correct, and so was the whole chain that
 * TELLS the user about it:
 *
 *     counter.getCapNotice()  ->  gate.getMeter().capNotice
 *     -> preload refundCappedEntitlementTask / ackEntitlementCapNotice
 *     -> renderer/js/entitlement-meter.js (banner + refund button)
 *
 * But `getCapNotice()` reports only units that are ALREADY closed, and the
 * only code that closed them was `_activeUnitFor()` — reached exclusively from
 * `beginOrContinue()` / `recordAction()`. `recordAction()` has no caller
 * anywhere in the app, so in practice an overrunning task was discovered only
 * when the user's NEXT instruction arrived, minutes or hours later. Between
 * those two moments the task kept running, nothing was charged correctly, and
 * no banner could possibly render. A 20-minute cap with no clock is not a cap.
 *
 * This module is that clock. It sweeps open units, closes the ones that have
 * passed a cap (via `counter.enforceCaps()`, which shares one `_capStateOf()`
 * definition with the lazy path so the two can never disagree), and hands the
 * result to an injected `onCap` so the caller can voice it immediately.
 *
 * Design rules:
 *   - FAIL OPEN. A watcher that throws must never break the host's tick loop.
 *   - NO PRICING LOGIC. Thresholds come from the counter; nothing is hardcoded.
 *   - IDEMPOTENT. `start()` twice is one timer; `stop()` always cleans up.
 *   - QUIET BY DEFAULT. With no target it is inert, not an error.
 */

const DEFAULT_CAP_WATCH_INTERVAL_MS = 30 * 1000;
const MIN_INTERVAL_MS = 1000;

let logger;
try {
  logger = require("../runtime/logger.js");
} catch (_) {
  // optional runtime/logger dependency — console fallback is the documented degrade (safe to ignore)
  logger = console;
}

class DeepTaskCapWatch {
  /**
   * @param {object} [opts]
   * @param {object} [opts.gate]        EntitlementGate (preferred target)
   * @param {object} [opts.counter]     DeepTaskCounter (fallback target)
   * @param {number} [opts.intervalMs]  sweep cadence, clamped to >= MIN_INTERVAL_MS
   * @param {() => number} [opts.clock]
   * @param {(report: object) => void} [opts.onCap]  told about each NEW closure
   */
  constructor(opts = {}) {
    this.gate = opts.gate || null;
    this.counter = opts.counter || null;
    this.intervalMs = Number.isFinite(opts.intervalMs)
      ? Math.max(MIN_INTERVAL_MS, opts.intervalMs)
      : DEFAULT_CAP_WATCH_INTERVAL_MS;
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this.onCap = typeof opts.onCap === "function" ? opts.onCap : null;
    this._timer = null;
    this._seen = new Set();
    this._lastReport = null;
  }

  /** Whichever object can actually enforce caps. */
  _target() {
    if (this.gate && typeof this.gate.enforceCaps === "function") return this.gate;
    if (this.counter && typeof this.counter.enforceCaps === "function") return this.counter;
    return null;
  }

  /**
   * One sweep. Safe to call as often as you like; safe to call when unbound.
   *
   * @param {number} [now]
   * @returns {{closed: Array<object>, count: number, fresh: Array<object>,
   *            notice: object|null, at: number, error?: string}}
   */
  sweep(now) {
    const at = Number.isFinite(now) ? now : this._clock();
    const target = this._target();
    const empty = { closed: [], count: 0, fresh: [], notice: null, at };
    if (!target) return empty;

    let report;
    try {
      report = target.enforceCaps(at) || {};
    } catch (e) {
      logger.warn?.(`[DeepTaskCapWatch] enforceCaps failed (fail-open): ${e.message}`);
      return Object.assign({}, empty, { error: e.message });
    }

    const closed = Array.isArray(report.closed) ? report.closed : [];
    const fresh = [];
    for (const c of closed) {
      const id = `${c.taskKey}|${c.endReason}|${c.at}`;
      if (this._seen.has(id)) continue;
      this._seen.add(id);
      fresh.push(c);
    }

    const out = {
      closed,
      count: closed.length,
      fresh,
      notice: report.notice || null,
      at,
    };
    this._lastReport = out;

    // Bible §5 — a stopped task is spoken about once, immediately.
    if (fresh.length && this.onCap) {
      try {
        this.onCap(out);
      } catch (e) {
        logger.warn?.(`[DeepTaskCapWatch] onCap handler failed (fail-open): ${e.message}`);
      }
    }
    return out;
  }

  /** Start sweeping. Idempotent; inert (not throwing) when nothing is bound. */
  start() {
    if (this._timer) return this;
    if (!this._target()) return this;
    const tick = () => {
      try {
        this.sweep();
      } catch (e) {
        logger.warn?.(`[DeepTaskCapWatch] tick failed (fail-open): ${e.message}`);
      }
    };
    this._timer = setInterval(tick, this.intervalMs);
    if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
    return this;
  }

  /** Stop sweeping. Safe to call repeatedly. */
  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    return this;
  }

  isRunning() {
    return !!this._timer;
  }

  /** Last sweep report (null before the first sweep) — for diagnostics. */
  getLastReport() {
    return this._lastReport;
  }
}

module.exports = {
  DeepTaskCapWatch,
  DEFAULT_CAP_WATCH_INTERVAL_MS,
  MIN_INTERVAL_MS,
};
