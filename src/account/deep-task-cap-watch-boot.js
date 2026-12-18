/**
 * W152 — Deep Task cap-watch BOOT wiring.
 *
 * Bible §4 says one Deep Task may run at most 20 minutes / 150 actions.
 * Bible §5 says the product must NEVER go silent about it.
 *
 * W150 shipped the clock itself (`deep-task-cap-watch.js`): a sweeper that
 * calls `gate.enforceCaps()` and reports newly-closed units through `onCap`.
 * But nothing ever constructed it. Verified before writing this file:
 *
 *     grep -rn 'deep-task-cap-watch' src/ --include=*.js | grep -v src/tests
 *     -> (no results)
 *
 * A module that is only referenced by its own test is not a feature. So the
 * 20-minute cap still had no clock in the real app: overrunning units were
 * discovered only when the user's NEXT instruction arrived, exactly the state
 * W150 was written to end.
 *
 * This module is that missing wiring, and nothing else:
 *
 *   - it does NOT re-implement cap rules (thresholds stay inside the counter),
 *   - it does NOT add pricing logic (the meter it voices is the gate's own),
 *   - it does NOT live in main.js (that file carries a zero-slack byte ratchet
 *     r75-G6 / r77-G8, so every inline block there is debt charged to the AME
 *     split stream — same reasoning as pro-heartbeat-boot.js, W145).
 *
 * LAZY BINDING — the whole reason this is a separate file.
 *
 * The main-process gate does not exist at boot. It is created on first use by
 * `ToolExecutor._getEntitlementGate()` and cached there; main.js resolves it
 * five separate times through that getter rather than holding a reference.
 * Constructing the watcher with a gate therefore cannot work — at boot the
 * getter returns null and the watcher's own `start()` would refuse to arm
 * ("inert when nothing is bound"). The fix is a thin lazy proxy that resolves
 * the live gate on every sweep. The sweeper stays untouched and unaware.
 *
 * Consequence, stated honestly: a lazy proxy always *looks* bound, so the
 * timer always arms even before a gate exists. Each tick is then one getter
 * read plus a no-op — no I/O, no network, unref'd. That is a far better
 * trade than a clock that silently never starts.
 *
 * FAIL OPEN — as everywhere else in this workstream. A watcher that throws
 * must never break the host's boot or its tick loop.
 */

const { DeepTaskCapWatch, DEFAULT_CAP_WATCH_INTERVAL_MS } = require("./deep-task-cap-watch");

let logger;
try {
  logger = require("../runtime/logger.js");
} catch (e) {
  // [W1110-A72] runtime/logger.js missing or failed to load — name it, don't
  // swallow it. console keeps every later log.warn/log.info call working (fail-open).
  console.warn?.(
    `[DeepTaskCapWatchBoot] runtime logger unavailable, falling back to console (fail-open): ${String(e?.message || e).slice(0, 120)} [W1110-A72]`
  );
  logger = console;
}

const METER_CHANNEL = "entitlement-meter";

/**
 * Resolve the live gate from whatever we were handed.
 *
 * Accepted shapes, in precedence order:
 *   1. ToolExecutor        -> _getEntitlementGate() (the real main-process shape)
 *   2. anything with       -> getEntitlementGate()
 *   3. a gate or counter   -> itself, when it exposes enforceCaps()
 *
 * @returns {object|null}
 */
function resolveGate(target) {
  if (!target || typeof target !== "object") return null;
  try {
    if (typeof target._getEntitlementGate === "function") {
      const gate = target._getEntitlementGate();
      if (gate) return gate;
    }
    if (typeof target.getEntitlementGate === "function") {
      const gate = target.getEntitlementGate();
      if (gate) return gate;
    }
  } catch (e) {
    logger.warn?.(`[DeepTaskCapWatchBoot] gate getter failed (fail-open): ${e.message}`);
    return null;
  }
  if (typeof target.enforceCaps === "function") return target;
  return null;
}

/**
 * A stand-in gate whose `enforceCaps()` resolves the real one per sweep.
 * Keeps `DeepTaskCapWatch` completely unaware that binding is deferred.
 */
function createLazyGateTarget(target) {
  return {
    enforceCaps(now) {
      const gate = resolveGate(target);
      if (!gate || typeof gate.enforceCaps !== "function") {
        return { closed: [], count: 0, notice: null };
      }
      return gate.enforceCaps(now);
    },
  };
}

/**
 * Default voice for a stopped task: re-push the gate's own meter payload on the
 * channel the renderer already listens to (`onEntitlementMeter`, preload.js).
 *
 * This deliberately reuses the existing broadcast at tool-executor.js — the
 * payload carries `capNotice`, so the banner + refund button that W90 built
 * light up with no new renderer code and no invented numbers. Pushing it the
 * moment the unit closes is the difference between "never silent" (Bible §5)
 * and "silent until the user types again".
 */
function makeDefaultNotifier(target, log) {
  return function notifyCap() {
    try {
      const gate = resolveGate(target);
      if (!gate || typeof gate.getMeter !== "function") return;
      const meter = gate.getMeter();
      if (!meter) return;
      const { BrowserWindow } = require("electron");
      const windows = BrowserWindow.getAllWindows ? BrowserWindow.getAllWindows() : [];
      for (const w of windows) {
        if (w && typeof w.isDestroyed === "function" && w.isDestroyed()) continue;
        if (w?.webContents && typeof w.webContents.send === "function") {
          w.webContents.send(METER_CHANNEL, meter);
        }
      }
    } catch (e) {
      /* headless / no window yet / no electron — the timer still runs */
      log.warn?.(`[DeepTaskCapWatchBoot] notify skipped (fail-open): ${e.message}`);
    }
  };
}

/**
 * Boot the cap watcher.
 *
 * @param {object}  [opts]
 * @param {object}  [opts.toolExecutor] ToolExecutor (preferred — lazy getter)
 * @param {object}  [opts.gate]         EntitlementGate (direct, for tests)
 * @param {object}  [opts.counter]      DeepTaskCounter (fallback target)
 * @param {number}  [opts.intervalMs]   sweep cadence (clamped inside the watcher)
 * @param {() => number} [opts.clock]
 * @param {Function} [opts.notify]      override the cap voice
 * @param {object}  [opts.logger]
 * @param {boolean} [opts.sweepOnBoot]  close units left over from a previous run (default true)
 * @returns {DeepTaskCapWatch|null} null only if construction itself failed
 */
function startDeepTaskCapWatch(opts = {}) {
  const log = opts.logger || logger;
  try {
    const target = opts.gate || opts.counter || opts.toolExecutor || null;
    if (!target) {
      log.warn?.("[DeepTaskCapWatchBoot] no gate/counter/executor supplied — not started");
      return null;
    }

    const notify = typeof opts.notify === "function" ? opts.notify : makeDefaultNotifier(target, log);

    const watch = new DeepTaskCapWatch({
      gate: createLazyGateTarget(target),
      intervalMs: Number.isFinite(opts.intervalMs) ? opts.intervalMs : DEFAULT_CAP_WATCH_INTERVAL_MS,
      clock: typeof opts.clock === "function" ? opts.clock : undefined,
      onCap: (report) => {
        try {
          notify(report);
        } catch (e) {
          log.warn?.(`[DeepTaskCapWatchBoot] notify failed (fail-open): ${e.message}`);
        }
      },
    });

    // A task that overran while the app was closed is still over at launch.
    // One guarded sweep closes it immediately instead of waiting a tick.
    if (opts.sweepOnBoot !== false) {
      try {
        watch.sweep();
      } catch (e) {
        log.warn?.(`[DeepTaskCapWatchBoot] boot sweep failed (fail-open): ${e.message}`);
      }
    }

    watch.start();

    try {
      const { app } = require("electron");
      if (app && typeof app.on === "function") {
        app.on("before-quit", () => watch.stop());
      }
    } catch (e) {
      // [W1110-A72] headless/test context — the interval is unref'd anyway, but a
      // missing before-quit hook means the sweep stays armed until process exit.
      // Leave a bounded trail instead of silence; boot still succeeds (fail-open).
      log.warn?.(
        `[DeepTaskCapWatchBoot] before-quit hook not registered (fail-open): ${String(e?.message || e).slice(0, 120)} [W1110-A72]`
      );
    }

    log.info?.(`[DeepTaskCapWatchBoot] armed (every ${watch.intervalMs}ms)`);
    return watch;
  } catch (e) {
    log.warn?.(`[DeepTaskCapWatchBoot] boot failed (non-fatal): ${e.message}`);
    return null;
  }
}

module.exports = {
  startDeepTaskCapWatch,
  resolveGate,
  createLazyGateTarget,
  METER_CHANNEL,
  DEFAULT_CAP_WATCH_INTERVAL_MS,
};
