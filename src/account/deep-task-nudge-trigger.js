/**
 * W113 — Deep-task nudge trigger (Launch Bible §7, self-promote placement #2).
 *
 * WHY THIS EXISTS
 * ---------------
 * W91 shipped `entitlement-nudge.js` (the banner), W105 gave it a boot hook, an
 * IPC bridge and real context — but placement #2 ("right after a successful
 * task") still had ZERO production caller: `tool-executor.js` never pushes the
 * `entitlement-nudge` channel. So the single highest-converting self-promote
 * moment in the product could never be shown.
 *
 * `tool-executor.js` belongs to another stream, so instead of editing it we hook
 * the very same signal the product already emits when a Deep Task finishes:
 * `gate.noteDeepTaskCompleted()`. That is the exact signal W109 wraps to pay the
 * referrer, so both halves of the post-task moment stay welded to one event and
 * can never drift apart.
 *
 * HARD RULES (each pinned by a test)
 * ----------------------------------
 *  1. NEVER throw, NEVER block. A nudge is a nicety; a crashed billing signal
 *     would be a catastrophe. The original call runs first and untouched, and
 *     its return value is passed through verbatim.
 *  2. NOTHING is decided here. No price, no quota, no trial length — the payload
 *     comes from `gate.getNudgeContext()`, which reads the SAME clock the gate
 *     bills from.
 *  3. NEVER celebrate a failure. A task that did not run, or that was refunded/
 *     capped, must not produce a "well done" banner — that would be a lie.
 *  4. Idempotent per gate: attaching twice must not double-wrap (double push).
 *  5. A missing/dead `send` is not fatal — we degrade to "no banner", never to
 *     a thrown exception on the task-completion path.
 */

const logger = require("../runtime/logger.js");
const { makeNudgeDetach } = require("./nudge-detach-owner.js");

/** Marks a gate that already has the nudge wrapper. Symbol => no collisions. */
const ATTACH_FLAG = Symbol.for("yoy.deepTaskNudge.attached");

/** The one channel the renderer listens on (see preload.js `onEntitlementNudge`). */
const NUDGE_CHANNEL = "entitlement-nudge";

/**
 * Was this completion a genuine success worth celebrating?
 *
 * `ran === false` means the task never actually got going (blocked / not
 * started) and an explicit non-completed outcome means it failed. In both cases
 * the refund path already spoke to the user; a banner would be dishonest.
 *
 * @param {object} callOpts
 * @returns {boolean}
 */
function wasSuccessfulCompletion(callOpts) {
  if (!callOpts || typeof callOpts !== "object") return true; // legacy call
  if (callOpts.ran === false) return false;
  const outcome = typeof callOpts.outcome === "string" ? callOpts.outcome : "completed";
  return outcome === "completed" || outcome === "success";
}

/**
 * Attach the placement-#2 nudge emitter to a live EntitlementGate.
 *
 * @param {object} opts
 * @param {object} opts.gate              live EntitlementGate (required)
 * @param {(channel:string, data:object)=>void} opts.send  IPC sender (main-side)
 * @param {() => number} [opts.clock]
 * @returns {{ok:boolean, attached:boolean, reason:string, detach:Function}}
 */
function attachDeepTaskNudge(opts = {}) {
  const gate = opts.gate;
  const detachNoop = () => false;

  if (!gate || typeof gate.noteDeepTaskCompleted !== "function") {
    return { ok: false, attached: false, reason: "gate_unavailable", detach: detachNoop };
  }
  if (gate[ATTACH_FLAG]) {
    return { ok: true, attached: false, reason: "already_attached", detach: detachNoop };
  }
  if (typeof opts.send !== "function") {
    // Not fatal: the meter still works, the banner simply cannot be pushed.
    return { ok: false, attached: false, reason: "send_unavailable", detach: detachNoop };
  }

  const original = gate.noteDeepTaskCompleted;
  const clock = typeof opts.clock === "function" ? opts.clock : Date.now;
  const send = opts.send;

  function wrappedNoteDeepTaskCompleted(callOpts = {}) {
    // 1. The product's own work FIRST and untouched — same return contract.
    const result = original.call(gate, callOpts);

    // 2. Then, and only then, the nicety.
    try {
      if (!wasSuccessfulCompletion(callOpts)) return result;
      if (typeof gate.getNudgeContext !== "function") return result;

      const now = Number.isFinite(callOpts.now) ? callOpts.now : clock();
      const ctx = gate.getNudgeContext({ now, justCompletedTask: true });
      if (!ctx || typeof ctx !== "object") return result;

      // Fail-soft on a dead renderer: the window may be closing/closed.
      try {
        send(NUDGE_CHANNEL, ctx);
      } catch (e) {
        logger.warn?.(`[DeepTaskNudge] send failed (ignored): ${e.message}`);
      }
    } catch (e) {
      logger.warn?.(`[DeepTaskNudge] context skipped: ${e.message}`);
    }

    return result;
  }

  try {
    gate.noteDeepTaskCompleted = wrappedNoteDeepTaskCompleted;
    gate[ATTACH_FLAG] = { detach: null };
  } catch (e) {
    logger.warn?.(`[DeepTaskNudge] attach failed: ${e.message}`);
    return { ok: false, attached: false, reason: "attach_failed", detach: detachNoop };
  }

  const detach = makeNudgeDetach(gate, ATTACH_FLAG, "noteDeepTaskCompleted", original);

  return { ok: true, attached: true, reason: "attached", detach };
}

module.exports = {
  NUDGE_CHANNEL,
  attachDeepTaskNudge,
  wasSuccessfulCompletion,
};
