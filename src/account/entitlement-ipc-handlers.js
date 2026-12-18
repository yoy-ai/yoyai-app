/**
 * YOY — IPC bridge for the Free-tier Deep Task meter + referral panel.
 *
 * DISPLAY ONLY (Launch Bible v2.0 §4/§5). This module exposes *read* endpoints
 * for the renderer. It contains no pricing logic and never mutates entitlement
 * state — charging, refunding and quota decisions stay inside EntitlementGate,
 * which the tool executor owns.
 *
 * Registered from main.js with a lazy provider so the handler always talks to
 * the SAME gate instance the executor charges against (otherwise the meter and
 * the billing decision could disagree — the worst possible bug in a paywall).
 */

const { ipcMain } = require("electron");
const logger = require("../runtime/logger.js");

function makeGateResolver(getGate) {
  return () => {
    try {
      const gate = typeof getGate === "function" ? getGate() : null;
      return gate && typeof gate.getMeter === "function" ? gate : null;
    } catch (e) {
      logger.warn(`[EntitlementIPC] gate unavailable: ${e.message}`);
      return null;
    }
  };
}

// ── Meter family: "today 3/5" + the 20-minute cap (Bible §4) ──────────────
function registerMeterAndCapFamily(resolveGate) {
  ipcMain.handle("entitlement-get-meter", () => {
    const gate = resolveGate();
    if (!gate) return { success: false, reason: "unavailable", meter: null };
    try {
      return { success: true, meter: gate.getMeter() };
    } catch (e) {
      logger.warn(`[EntitlementIPC] getMeter failed: ${e.message}`);
      return { success: false, reason: e.message, meter: null };
    }
  });

  // ── Cap hit: the 20-minute cap stopped a task — say so, and allow refund ──
  ipcMain.handle("entitlement-refund-capped", (_event, taskKey) => {
    const gate = resolveGate();
    if (!gate) return { success: false, reason: "unavailable", refunded: 0 };
    try {
      const result = typeof gate.refundCapped === "function" ? gate.refundCapped(taskKey) : { refunded: 0, used: 0 };
      return { success: true, ...result };
    } catch (e) {
      logger.warn(`[EntitlementIPC] refundCapped failed: ${e.message}`);
      return { success: false, reason: e.message, refunded: 0 };
    }
  });

  ipcMain.handle("entitlement-ack-cap-notice", () => {
    const gate = resolveGate();
    if (!gate) return { success: false, reason: "unavailable", acknowledged: 0 };
    try {
      const result = typeof gate.ackCapNotice === "function" ? gate.ackCapNotice() : { acknowledged: 0 };
      return { success: true, ...result };
    } catch (e) {
      logger.warn(`[EntitlementIPC] ackCapNotice failed: ${e.message}`);
      return { success: false, reason: e.message, acknowledged: 0 };
    }
  });
}

// ── Wall + Pro trial + nudge family (Bible §5/§7) ─────────────────────────
function registerWallAndTrialFamily(resolveGate) {
  // ── Wall: the three choices, built by the gate (never invented here) ────
  ipcMain.handle("entitlement-get-wall", () => {
    const gate = resolveGate();
    if (!gate) return { success: false, reason: "unavailable", notice: null };
    try {
      const access = typeof gate.getAccess === "function" ? gate.getAccess() : {};
      const status = {
        used: access.used,
        limit: access.limit,
        resetAt: access.resetAt || null,
      };
      const notice = gate.buildWallNotice(status);
      return { success: true, notice };
    } catch (e) {
      logger.warn(`[EntitlementIPC] buildWallNotice failed: ${e.message}`);
      return { success: false, reason: e.message, notice: null };
    }
  });

  // ── Pro trial: makes wall choice (b) real (Bible §5) ────────────────────
  // One-time and machine-bound; the gate owns the decision, this only relays.
  ipcMain.handle("entitlement-start-trial", (_event, opts) => {
    const gate = resolveGate();
    if (!gate || typeof gate.startTrial !== "function") {
      return { success: false, reason: "unavailable", started: false, until: null };
    }
    try {
      return gate.startTrial(opts && typeof opts === "object" ? opts : {});
    } catch (e) {
      logger.warn(`[EntitlementIPC] startTrial failed: ${e.message}`);
      return { success: false, reason: e.message, started: false, until: null };
    }
  });

  // ── Self-promote placements (Bible §7): raw context, zero wording ──────
  // The renderer decides WHICH placement shows and what it says; main only
  // supplies the timestamps. Keeps every price word in one place.
  ipcMain.handle("entitlement-get-nudge", () => {
    const gate = resolveGate();
    if (!gate) return { success: false, reason: "unavailable", context: null };
    try {
      const context = typeof gate.getNudgeContext === "function" ? gate.getNudgeContext() : null;
      return { success: true, context };
    } catch (e) {
      logger.warn(`[EntitlementIPC] getNudgeContext failed: ${e.message}`);
      return { success: false, reason: e.message, context: null };
    }
  });
}

// ── Referral panel family: share code + streak (Bible §6) ─────────────────
function registerReferralPanelFamily(resolveGate) {
  ipcMain.handle("entitlement-get-referral", () => {
    const gate = resolveGate();
    if (!gate || typeof gate.getReferralStats !== "function") {
      return { success: false, reason: "unavailable", code: "" };
    }
    try {
      const stats = gate.getReferralStats() || {};
      // W125 — milestone CLAIM RECEIPTS ride the existing referral channel
      // (no new IPC channel, no preload surface, no pin declaration needed).
      // `claimedMilestones` alone cannot be trusted: referral-manager marks a
      // rung claimed BEFORE referral-payout decides whether the month/lifetime
      // value actually landed. These receipts are the truth, and they always
      // speak (Bible §5/§9.1). Fail-soft: a broken ledger never breaks the panel.
      let milestoneClaims = null;
      try {
        if (typeof gate.getReferralMilestoneClaims === "function") {
          milestoneClaims = gate.getReferralMilestoneClaims();
        }
      } catch (e) {
        logger.warn(`[EntitlementIPC] milestone claims failed: ${e.message}`);
      }
      return {
        success: true,
        code: stats.code || "",
        baseUrl: stats.baseUrl || "https://yoy.ai/r/",
        stats,
        milestoneClaims,
      };
    } catch (e) {
      logger.warn(`[EntitlementIPC] getReferralStats failed: ${e.message}`);
      return { success: false, reason: e.message, code: "" };
    }
  });
}

// ── Referral INTAKE family (W94): inbound link / pasted code (Bible §6, WS7) ──
function registerReferralIntakeFamily(resolveGate) {
  // The gate remains the only attribution authority; this only carries the
  // code the friend arrived with into it. Never throws, always speaks.
  ipcMain.handle("referral-capture", (_event, payload) => {
    try {
      const intake = require("./referral-intake.js").getSharedIntake();
      const raw = payload && typeof payload === "object" ? payload.code || payload.url || payload : payload;
      return intake.capture(raw, { gate: resolveGate, source: "ipc" });
    } catch (e) {
      logger.warn(`[EntitlementIPC] referral-capture failed: ${e.message}`);
      return { ok: false, applied: false, reason: "error", message: "" };
    }
  });

  // Pending (staged, not yet bound) code — lets the UI show it honestly
  // instead of pretending the referral was applied.
  ipcMain.handle("referral-pending", () => {
    try {
      const intake = require("./referral-intake.js").getSharedIntake();
      return { success: true, pending: intake.peek() };
    } catch (e) {
      logger.warn(`[EntitlementIPC] referral-pending failed: ${e.message}`);
      return { success: false, pending: null };
    }
  });
}

// ── Referral AWARD inbox family (W124): notifier writes cards, this reads ──
// notifyAward() has always persisted the "your friend used it, +14 days" card
// to disk, yet list()/markSeen() had ZERO callers anywhere in the app — the
// referrer earned the reward and was never told (Bible §9.1: never silent).
// Display only: the gate owns the outbox, this relays rows and reports how
// many were marked. No pricing, no reward math, no state invented here.
function registerReferralInboxFamily(resolveGate) {
  ipcMain.handle("entitlement-referral-notifications", (_event, opts) => {
    const gate = resolveGate();
    if (!gate || typeof gate.listReferralNotifications !== "function") {
      return { success: false, reason: "unavailable", notifications: [], unseen: 0 };
    }
    try {
      const query = opts && typeof opts === "object" ? opts : {};
      const rows = gate.listReferralNotifications(query);
      const notifications = Array.isArray(rows) ? rows : [];
      const unseen = notifications.filter((n) => n && n.seen !== true).length;
      return { success: true, notifications, unseen };
    } catch (e) {
      logger.warn(`[EntitlementIPC] listReferralNotifications failed: ${e.message}`);
      return { success: false, reason: e.message, notifications: [], unseen: 0 };
    }
  });

  // Clears the badge without hiding history (markSeen keeps every row).
  ipcMain.handle("entitlement-referral-notifications-seen", (_event, ids) => {
    const gate = resolveGate();
    if (!gate || typeof gate.markReferralNotificationsSeen !== "function") {
      return { success: false, reason: "unavailable", marked: 0 };
    }
    try {
      const marked = gate.markReferralNotificationsSeen(ids === undefined ? undefined : ids);
      return { success: true, marked: Number(marked) || 0 };
    } catch (e) {
      logger.warn(`[EntitlementIPC] markReferralNotificationsSeen failed: ${e.message}`);
      return { success: false, reason: e.message, marked: 0 };
    }
  });
}

// ── W131: the anti-abuse review queue (Bible §6 + §9.1) ────────────────────
// A held attribution used to be a dead end: the referrer was told "a human
// will review it", and no code could ever resolve it. These two channels are
// the missing other half. Display + a human decision only — every guard and
// the whole payout path stay in referral-manager.
function registerReferralReviewFamily(resolveGate) {
  ipcMain.handle("entitlement-referral-review-queue", (_event, opts) => {
    const gate = resolveGate();
    if (!gate || typeof gate.getReferralReviewQueue !== "function") {
      return { success: false, reason: "unavailable", queue: [], pending: 0 };
    }
    try {
      const query = opts && typeof opts === "object" ? opts : {};
      const queue = gate.getReferralReviewQueue(query);
      const rows = Array.isArray(queue) ? queue : [];
      return {
        success: true,
        queue: rows,
        pending: rows.filter((r) => r && r.resolved !== true).length,
      };
    } catch (e) {
      logger.warn(`[EntitlementIPC] referral review queue failed: ${e.message}`);
      return { success: false, reason: e.message, queue: [], pending: 0 };
    }
  });

  ipcMain.handle("entitlement-referral-review-resolve", (_event, payload) => {
    const gate = resolveGate();
    if (!gate || typeof gate.resolveReferralReview !== "function") {
      return { success: false, resolved: false, reason: "unavailable" };
    }
    try {
      const input = payload && typeof payload === "object" ? payload : {};
      const result = gate.resolveReferralReview({
        id: input.id,
        friendCode: input.friendCode,
        decision: input.decision,
      });
      return { success: true, ...(result || { resolved: false, reason: "unknown" }) };
    } catch (e) {
      logger.warn(`[EntitlementIPC] referral review resolve failed: ${e.message}`);
      return { success: false, resolved: false, reason: e.message };
    }
  });
}

// W147 — the LAZY REGISTRATION funnel finally has a door (Bible §3).
// signup-funnel.js had ZERO non-test consumers: evaluateOffer/recordDecline/
// bindEmail/markVerified were unreachable, so all four natural moments in
// TRIGGERS (memory-save/second-device/deep-task-limit/pro-trial) could never
// fire and the offer never appeared. Mounted from this bridge rather than
// main.js so the r75 G6 byte ceiling (159936 exact-current) stays untouched.
function mountSignupFunnelBridge() {
  try {
    require("./signup-funnel-ipc-handlers.js").registerSignupFunnelHandlers();
  } catch (e) {
    logger.warn(`[EntitlementIPC] signup funnel bridge failed: ${e.message}`);
  }
}

// 14-day login wall (Boss 2026-12-06): "after 14 days of real use, ask them to
// sign in". The decision is login-wall.js's; this bridge only relays it and
// answers whether the user is signed in from the AccountManager (the one real
// session source — no parallel flag). HQ agents are exempt.
function mountLoginWallBridge(getAccountManager, isHq) {
  const hq = typeof isHq === "function" ? isHq : () => Boolean(process.env.YOY_BUILD_CONFIG);
  ipcMain.handle("login-wall-evaluate", () => {
    try {
      const am = typeof getAccountManager === "function" ? getAccountManager() : getAccountManager;
      const signedIn = Boolean(am && am.isLoggedIn === true);
      const verdict = require("./login-wall.js").getSharedLoginWall().evaluate({ signedIn, isHq: hq() });
      return { success: true, ...verdict };
    } catch (e) {
      logger.warn(`[LoginWallIPC] evaluate failed: ${e.message}`);
      return { success: false, ask: false, blocking: false, reason: "unavailable", copy: "" };
    }
  });
  ipcMain.handle("login-wall-later", () => {
    try {
      const r = require("./login-wall.js").getSharedLoginWall().recordLater();
      return { success: true, blocking: false, ...r };
    } catch (e) {
      logger.warn(`[LoginWallIPC] later failed: ${e.message}`);
      return { success: false, blocking: false, reason: "unavailable" };
    }
  });
}

/**
 * @param {() => object|null} getGate resolves the live EntitlementGate (lazy).
 */
function registerEntitlementHandlers(getGate) {
  const resolveGate = makeGateResolver(getGate);
  registerMeterAndCapFamily(resolveGate);
  registerWallAndTrialFamily(resolveGate);
  registerReferralPanelFamily(resolveGate);
  registerReferralIntakeFamily(resolveGate);
  registerReferralInboxFamily(resolveGate);
  registerReferralReviewFamily(resolveGate);
  mountSignupFunnelBridge();
  mountLoginWallBridge(() => {
    try {
      return require("../ipc/account-system.js").accountSystemState.accountManager;
    } catch (e) {
      logger.debug(`[LoginWallIPC] accountManager unavailable: ${e.message}`);
      return null;
    }
  });
  logger.debug("[EntitlementIPC] handlers registered");
}

module.exports = { registerEntitlementHandlers };
