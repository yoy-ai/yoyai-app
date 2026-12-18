/**
 * YOY — REFERRAL BRIDGE WIRING  (W109, Launch Bible §5/§6)
 * =======================================================
 * THE DEFECT THIS FIXES
 * ---------------------
 * W107 built `referral-completion-bridge.js` — the module that pays the
 * REFERRER side of a two-sided referral. It shipped with **zero production
 * callers** (grep: hits only inside its own test file). So the Bible §6 promise
 * "both sides get 14 days" was still one-sided in production: the friend's
 * welcome bonus fired from `gate.checkTool() -> noteDeepTaskCompleted()`, and
 * the referrer's 14 days never fired at all.
 *
 * WHY WE HOOK `gate.noteDeepTaskCompleted`, AND ONLY THAT
 * ------------------------------------------------------
 * Symmetry. That method is *already* the single production signal for "a
 * genuine deep task just ran on this machine" — it is what pays the referee.
 * If the referrer were hooked anywhere else, the two halves of ONE award could
 * disagree (friend paid, referrer not; or worse, referrer paid on a weaker
 * signal than the friend). One event, one award, two sides. Nothing here
 * invents a second notion of "completed".
 *
 * RULES
 *   - ROUTING ONLY. No pricing/quota/trial length/cap: eligibility checks
 *     (6/year, self-referral, same-machine, same-IP) stay inside referral-manager.
 *   - NEVER BREAK THE CALLER. `gate.noteDeepTaskCompleted` runs on the hot path
 *     of every billable Deep Task. A referral bug must never fail a task, so
 *     the hook is fail-soft and always re-returns the gate's own result.
 *   - NEVER SILENT (Bible §5). Whatever the bridge decides, its `message` is
 *     kept in `lastReport()` so the account screen can speak it. A silently
 *     dropped award is the exact defect class this file exists to kill.
 *   - IDEMPOTENT. Attaching twice is a no-op (`already_attached`), so a double
 *     main.js boot path can never double-pay.
 */

const logger = require("../runtime/logger.js");
const { ReferralCompletionBridge } = require("./referral-completion-bridge.js");

/** Instance flag — set once so re-attachment is a no-op. */
const ATTACH_FLAG = "__yoyReferralBridgeAttached";

/**
 * Registered channels, keyed PER ipcMain instance. Keying globally would be a
 * bug: a second ipcMain (or a re-entrant boot path) would silently skip every
 * handler and the account screen would show nothing. Electron also throws on a
 * duplicate channel for the SAME ipcMain, which is exactly what this prevents.
 */
const REGISTERED = new WeakMap();

let _shared = null;
let _lastReport = null;

/**
 * Process-wide bridge singleton (mirrors referral-intake.getSharedIntake()).
 * @param {object} [opts] passed to the constructor on first call only
 * @returns {ReferralCompletionBridge}
 */
function getSharedBridge(opts = {}) {
  if (!_shared) _shared = new ReferralCompletionBridge(opts);
  else if (opts.gate && !_shared._gate) _shared._gate = opts.gate;
  return _shared;
}

/** Test helper — forget the singleton. */
function resetSharedBridge() {
  _shared = null;
  _lastReport = null;
}

/** Last routing decision (read-only, for the account screen / ops). */
function lastReport() {
  return _lastReport;
}

/**
 * Attach the referrer-side award to the gate's genuine-completion signal.
 *
 * @param {object} opts
 * @param {object} opts.gate            live EntitlementGate (required)
 * @param {object} [opts.bridge]        explicit bridge (tests); default shared
 * @param {string} [opts.machineId]     override machine id
 * @param {string} [opts.ipHash]        same-IP check input, when known
 * @param {() => number} [opts.clock]
 * @returns {{ok:boolean, attached:boolean, reason:string, bridge:object|null, detach:Function}}
 */
function attachReferralBridge(opts = {}) {
  const gate = opts.gate;
  if (!gate || typeof gate.noteDeepTaskCompleted !== "function") {
    return { ok: false, attached: false, reason: "gate_unavailable", bridge: null, detach: () => false };
  }
  if (gate[ATTACH_FLAG]) {
    return {
      ok: true,
      attached: false,
      reason: "already_attached",
      bridge: gate[ATTACH_FLAG].bridge,
      detach: () => false,
    };
  }

  const bridge = opts.bridge || getSharedBridge({ gate, machineId: opts.machineId });
  if (!bridge || typeof bridge.noteFirstDeepTask !== "function") {
    return { ok: false, attached: false, reason: "bridge_unavailable", bridge: null, detach: () => false };
  }
  try {
    if (!bridge._gate) bridge._gate = gate;
  } catch (_e) {
    /* override-based bridge (tests) — nothing to bind */
    console.warn(`[ReferralWiring] gate binding skipped: ${String(_e?.message).slice(0, 100)}`);
  }

  const original = gate.noteDeepTaskCompleted;
  const clock = typeof opts.clock === "function" ? opts.clock : Date.now;

  function wrappedNoteDeepTaskCompleted(callOpts = {}) {
    // 1. The gate's own work first, untouched, so the referee side and the
    //    return contract behave exactly as before.
    const result = original.call(gate, callOpts);

    // 2. Then the referrer side (Bible §6). Never throws, never blocks.
    try {
      const noted = bridge.noteFirstDeepTask({
        outcome: typeof callOpts.outcome === "string" ? callOpts.outcome : "completed",
        ran: callOpts.ran !== false,
        now: Number.isFinite(callOpts.now) ? callOpts.now : clock(),
        friendMachineId: callOpts.friendMachineId || opts.machineId,
        ipHash: callOpts.ipHash || opts.ipHash,
      });
      _lastReport = noted;
      if (noted?.queued) {
        // Durable on disk already; the cloud push is best-effort and off the
        // hot path. fire-and-forget is deliberate: a slow/dead network must
        // never delay or fail the user's Deep Task.
        Promise.resolve()
          .then(() => bridge.drainOutbox({}))
          .then((drain) => {
            if (drain && drain.drained > 0) {
              _lastReport = { ..._lastReport, pushed: true, drain };
            }
          })
          .catch((e) => logger.warn?.(`[ReferralWiring] drain failed (queued): ${e.message}`));
      }
    } catch (e) {
      logger.warn?.(`[ReferralWiring] referrer award skipped: ${e.message}`);
    }

    return result;
  }

  Object.defineProperty(gate, ATTACH_FLAG, {
    value: { bridge, original, attachedAt: new Date(clock()).toISOString() },
    enumerable: false,
    configurable: true,
    writable: true,
  });
  gate.noteDeepTaskCompleted = wrappedNoteDeepTaskCompleted;

  logger.info?.("[ReferralWiring] referrer-side award attached to gate completion signal");

  const detach = () => {
    try {
      if (!gate[ATTACH_FLAG]) return false;
      gate.noteDeepTaskCompleted = original;
      delete gate[ATTACH_FLAG];
      return true;
    } catch (_e) {
      return false;
    }
  };

  return { ok: true, attached: true, reason: "attached", bridge, detach };
}

/**
 * IPC surface for the account screen + the inbound award path.
 * Call once from main.js after registerEntitlementHandlers().
 *
 * @param {object} opts
 * @param {object} [opts.ipcMain]   electron ipcMain (lazy-required when omitted)
 * @param {() => object|null} [opts.getBridge] lazy bridge resolver
 * @returns {{ok:boolean, channels:string[], reason?:string}}
 */
function registerReferralBridgeHandlers(opts = {}) {
  let ipcMain = opts.ipcMain;
  if (!ipcMain) {
    try {
      ipcMain = require("electron").ipcMain;
    } catch (e) {
      return { ok: false, channels: [], reason: `electron_unavailable: ${e.message}` };
    }
  }
  if (!ipcMain || typeof ipcMain.handle !== "function") {
    return { ok: false, channels: [], reason: "ipc_unavailable" };
  }

  const resolve = typeof opts.getBridge === "function" ? opts.getBridge : () => getSharedBridge();

  let channels = REGISTERED.get(ipcMain);
  if (!channels) {
    channels = new Set();
    REGISTERED.set(ipcMain, channels);
  }
  const skipped = [];

  const handle = (channel, fn) => {
    if (channels.has(channel)) {
      skipped.push(channel);
      return;
    }
    try {
      ipcMain.handle(channel, fn);
      channels.add(channel);
    } catch (e) {
      logger.warn?.(`[ReferralWiring] could not register ${channel}: ${e.message}`);
      skipped.push(channel);
    }
  };

  // Ops view: queued / reported / applied counts + the creds TODO.
  handle("referral-bridge-status", () => {
    try {
      const b = resolve();
      if (!b) return { success: false, reason: "unavailable", status: null, last: _lastReport };
      return { success: true, status: b.getStatus(), last: _lastReport };
    } catch (e) {
      return { success: false, reason: e.message, status: null, last: _lastReport };
    }
  });

  // One owner for the two async channel envelopes: resolve -> method check ->
  // await -> normalized {success, <key>}. Previously a verbatim twin x2.
  const bridgeCall = async (key, method, arg) => {
    try {
      const b = resolve();
      if (!b || typeof b[method] !== "function") {
        return { success: false, reason: "unavailable", [key]: null };
      }
      return { success: true, [key]: await b[method](arg) };
    } catch (e) {
      return { success: false, reason: e.message, [key]: null };
    }
  };

  // Inbound: a cloud row naming MY code is settled locally (gate enforces).
  handle("referral-bridge-apply-award", (_event, row) =>
    bridgeCall("result", "applyIncomingAward", row && typeof row === "object" ? row : {}),
  );

  // Redrain the outbox (app start, network back, account screen refresh).
  handle("referral-bridge-drain", () => bridgeCall("drain", "drainOutbox", {}));

  return {
    ok: true,
    channels: Array.from(channels),
    registered: Array.from(channels).filter((c) => !skipped.includes(c)),
    skipped,
  };
}

module.exports = {
  attachReferralBridge,
  registerReferralBridgeHandlers,
  getSharedBridge,
  resetSharedBridge,
  lastReport,
  ATTACH_FLAG,
};
