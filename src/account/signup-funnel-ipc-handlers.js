/**
 * YOY — IPC bridge for the LAZY REGISTRATION funnel (W147).
 *
 * Launch Bible v1.0 §3 promises registration is never a wall: the user starts
 * anonymous (Machine UUID), and we only ever *offer* an account at a natural,
 * user-initiated moment. `signup-funnel.js` has implemented that policy since
 * W101 — evaluateOffer() decides whether an offer may be shown right now,
 * recordDecline() stops us becoming a nag, bindEmail()/markVerified() move the
 * user to Layer 2 without ever touching the machine identity.
 *
 * And then the policy was unreachable. A full audit of the process turned up
 * exactly ONE non-test consumer of that module:
 *
 *     admin-launch-readiness.js:375  require("./signup-funnel.js")
 *                                    ... probe shouldBlock()
 *
 * admin-launch-readiness only *probes the invariant*. Nothing in the running
 * app ever called evaluateOffer(), recordDecline(), bindEmail() or
 * markVerified(). No IPC channel, no preload bridge, no renderer surface.
 *
 * Consequence, stated plainly: the four natural moments in TRIGGERS
 * (memory-save / second-device / deep-task-limit / pro-trial) could never
 * fire. The offer never appeared. The funnel was a policy with no door — and
 * shouldBlock() returning false was "proven" only because nothing was ever
 * asked. That is the §9.1 failure inverted: not a lie told to the user, but a
 * promise made to nobody.
 *
 * This file is the door. Discipline it obeys, without exception:
 *
 *   1. DECIDES NOTHING. Every offer/quiet/verification decision is the
 *      funnel's. This layer only relays a trigger and returns the funnel's
 *      own `copy` string verbatim — the same discipline the wall IPC follows
 *      (entitlement-ipc-handlers.js). If the funnel did not say it, this
 *      layer must not say it.
 *   2. NEVER A WALL. shouldBlock() is re-asserted on every response. A
 *      renderer that receives `blocking:true` would be a Bible §3 violation,
 *      so the bridge pins it false rather than letting one get through.
 *   3. NEVER SILENT (§9.1). Every exit path carries human copy — including
 *      the crash path, which returns a real sentence instead of an empty
 *      string.
 *   4. FAIL-SOFT. Registration rides ordinary product use. An exception here
 *      must never break a Deep Task, a memory save, or the app.
 *
 * Registered from entitlement-ipc-handlers.js (NOT main.js): main.js sits on a
 * zero-slack byte ceiling (r75 G6, 159936B exact-current), and this feature is
 * part of the entitlement/pricing surface that bridge already owns.
 *
 * Shape: one thin orchestrator (registerSignupFunnelHandlers) + one owner per
 * concern — host binding (_resolveIpcMain), shared machinery (_createSignupCtx),
 * and one registrar per channel family. Handler bodies are verbatim from the
 * pre-split bridge; nothing was rewritten, only rehomed.
 */

const logger = require("../runtime/logger.js");

/** §9.1 — the one sentence we say when the funnel itself is unavailable. */
const UNAVAILABLE_COPY = "呢個功能暫時未準備好，但唔會影響你而家用緊嘅嘢。";

/**
 * Owner of the host binding. ipcMain is injectable so the bridge is testable
 * without a live Electron host (and without depending on module-mock
 * interception of CJS require); in the app it is resolved lazily from the
 * electron module. Returns null (after speaking) when there is no host.
 *
 * @param {{ipcMain?: object}} [opts]
 * @returns {object|null}
 */
function _resolveIpcMain(opts) {
  let ipcMain = opts.ipcMain;
  if (!ipcMain) {
    try {
      ipcMain = require("electron").ipcMain;
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] electron unavailable: ${e.message}`);
      return null;
    }
  }
  if (!ipcMain || typeof ipcMain.handle !== "function") {
    logger.warn("[SignupFunnelIPC] no ipcMain.handle — bridge not registered");
    return null;
  }
  return ipcMain;
}

/**
 * Single owner of everything the registrars below share: the lazy funnel
 * resolver (injected test seam first, shared funnel second) and the uniform
 * failure envelope — always speaks, never blocks. Registers no channels.
 *
 * @param {{getFunnel?: () => object|null}} [opts] lazy resolver (test seam).
 */
function _createSignupCtx(opts) {
  const resolveFunnel = () => {
    try {
      if (typeof opts.getFunnel === "function") {
        const injected = opts.getFunnel();
        if (injected) return injected;
      }
      return require("./signup-funnel.js").getSharedFunnel();
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] funnel unavailable: ${e.message}`);
      return null;
    }
  };

  /** Uniform failure envelope: always speaks, never blocks. */
  const unavailable = (extra = {}) => ({
    success: false,
    reason: "unavailable",
    blocking: false, // Bible §3 — registration may never be a wall
    copy: UNAVAILABLE_COPY,
    ...extra,
  });

  return { resolveFunnel, unavailable };
}

/** ── Evaluate: may we offer an account at THIS natural moment? ────────────
 * The renderer never guesses a moment; it names one and the funnel decides. */
function _registerEvaluateHandler(ipcMain, { resolveFunnel, unavailable }) {
  ipcMain.handle("signup-funnel-evaluate", (_event, payload) => {
    const funnel = resolveFunnel();
    if (!funnel || typeof funnel.evaluateOffer !== "function") {
      return unavailable({ offer: false, cta: null, methods: [] });
    }
    try {
      const input = payload && typeof payload === "object" ? payload : { trigger: payload };
      const result = funnel.evaluateOffer(input.trigger, {
        now: Number.isFinite(input.now) ? input.now : undefined,
      });

      // Re-assert the §3 invariant on the wire, not just inside the module.
      let blocking = false;
      try {
        blocking = funnel.shouldBlock() === true;
      } catch (_e) {
        blocking = false;
      }
      if (blocking) {
        logger.warn("[SignupFunnelIPC] shouldBlock() returned true — forcing false (§3)");
      }

      return {
        success: true,
        ...result,
        blocking: false,
        // The three 1-click routes (§3): no password, no form, ever.
        methods:
          Array.isArray(result.methods) && result.methods.length ? result.methods : ["google", "apple", "magic-link"],
      };
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] evaluateOffer failed: ${e.message}`);
      return unavailable({ offer: false, cta: null, methods: [] });
    }
  });
}

/** ── Decline: "not now" is an answer, and it must be honoured ──────────── */
function _registerDeclineHandler(ipcMain, { resolveFunnel, unavailable }) {
  ipcMain.handle("signup-funnel-decline", (_event, payload) => {
    const funnel = resolveFunnel();
    if (!funnel || typeof funnel.recordDecline !== "function") {
      return unavailable({ declined: false, quiet: false });
    }
    try {
      const input = payload && typeof payload === "object" ? payload : {};
      const result = funnel.recordDecline({
        now: Number.isFinite(input.now) ? input.now : undefined,
      });
      const quiet = typeof funnel.isQuiet === "function" ? funnel.isQuiet() : false;
      return { success: true, blocking: false, ...(result || {}), quiet };
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] recordDecline failed: ${e.message}`);
      return unavailable({ declined: false, quiet: false });
    }
  });
}

/** ── State: what layer is this user on? (account screen reads this) ────── */
function _registerStateHandler(ipcMain, { resolveFunnel, unavailable }) {
  ipcMain.handle("signup-funnel-state", () => {
    const funnel = resolveFunnel();
    if (!funnel || typeof funnel.getState !== "function") {
      return unavailable({ state: null });
    }
    try {
      const state = funnel.getState();
      return {
        success: true,
        blocking: false,
        state,
        quiet: typeof funnel.isQuiet === "function" ? funnel.isQuiet() : false,
        layer2: typeof funnel.getLayer2Features === "function" ? funnel.getLayer2Features() : [],
      };
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] getState failed: ${e.message}`);
      return unavailable({ state: null });
    }
  });
}

/** ── Bind: Google / Apple / magic-link result lands here ────────────────
 * Machine id is the anti-abuse anchor and is never mutated by a bind
 * (module invariant 2). An unverified email is still valid — Layer 2 opens. */
function _registerBindEmailHandler(ipcMain, { resolveFunnel, unavailable }) {
  ipcMain.handle("signup-funnel-bind-email", (_event, payload) => {
    const funnel = resolveFunnel();
    if (!funnel || typeof funnel.bindEmail !== "function") {
      return unavailable({ bound: false, layer: 1 });
    }
    try {
      const input = payload && typeof payload === "object" ? payload : { email: payload };
      const result = funnel.bindEmail(input.email, {
        verified: input.verified === true,
        provider: input.provider,
        now: Number.isFinite(input.now) ? input.now : undefined,
      });
      return { success: true, blocking: false, ...(result || {}) };
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] bindEmail failed: ${e.message}`);
      return unavailable({ bound: false, layer: 1 });
    }
  });
}

/** ── Verify: magic link clicked / OAuth callback confirmed ────────────── */
function _registerMarkVerifiedHandler(ipcMain, { resolveFunnel, unavailable }) {
  ipcMain.handle("signup-funnel-mark-verified", (_event, payload) => {
    const funnel = resolveFunnel();
    if (!funnel || typeof funnel.markVerified !== "function") {
      return unavailable({ emailVerified: false });
    }
    try {
      const input = payload && typeof payload === "object" ? payload : {};
      const result = funnel.markVerified({
        now: Number.isFinite(input.now) ? input.now : undefined,
      });
      return { success: true, blocking: false, ...(result || {}) };
    } catch (e) {
      logger.warn(`[SignupFunnelIPC] markVerified failed: ${e.message}`);
      return unavailable({ emailVerified: false });
    }
  });
}

/**
 * @param {{getFunnel?: () => object|null, ipcMain?: object, emitOffer?: Function}} [opts]
 */
function registerSignupFunnelHandlers(opts = {}) {
  const ipcMain = _resolveIpcMain(opts);
  if (!ipcMain) return;

  const ctx = _createSignupCtx(opts);

  _registerEvaluateHandler(ipcMain, ctx);
  _registerDeclineHandler(ipcMain, ctx);
  _registerStateHandler(ipcMain, ctx);
  _registerBindEmailHandler(ipcMain, ctx);
  _registerMarkVerifiedHandler(ipcMain, ctx);

  ctxEmitHook(opts, ipcMain);

  logger.debug("[SignupFunnelIPC] handlers registered");
}

/**
 * Optional main→renderer offer event, used by the shell when it wants to push
 * an offer instead of waiting to be asked. Absent in tests / headless.
 */
function ctxEmitHook(opts, ipcMain) {
  if (typeof opts.emitOffer !== "function") return;
  try {
    ipcMain.handle("signup-funnel-emit", (_event, trigger) => {
      try {
        return opts.emitOffer(trigger) === true
          ? { success: true, blocking: false }
          : { success: false, blocking: false, copy: UNAVAILABLE_COPY };
      } catch (e) {
        logger.warn(`[SignupFunnelIPC] emitOffer failed: ${e.message}`);
        return { success: false, blocking: false, copy: UNAVAILABLE_COPY };
      }
    });
  } catch (e) {
    logger.warn(`[SignupFunnelIPC] emit hook skipped: ${e.message}`);
  }
}

/** The channels this bridge owns — pinned by w147 so a rename cannot go mute. */
const CHANNELS = Object.freeze([
  "signup-funnel-evaluate",
  "signup-funnel-decline",
  "signup-funnel-state",
  "signup-funnel-bind-email",
  "signup-funnel-mark-verified",
]);

module.exports = { registerSignupFunnelHandlers, CHANNELS, UNAVAILABLE_COPY };
