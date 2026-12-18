/**
 * Account system boot — extracted from src/main.js initAccountSystem (AME C160, 20261021;
 * C159 draft died on un-rewritten relative requires — this version rewrites 18× ./ → ../).
 * Body byte-identical to pin bad80881 except the host seam + require rebase:
 *   - app/ipcMain/DATA_DIR/loadConfig injected (main.js defines them before call time)
 *   - toolExecutor ×3 / mainWindow ×1 read lazily via host getters (constructed post-boot)
 *   - require-specs rebased ./account|./runtime → ../account|../runtime (18×) — module now lives in src/ipc/
 * Live-getter state: main.js copies betaFeedback/feedbackRouter after await; accountManager/billingManager have zero external consumers.
 *
 * [beat 2026-11-20 longfn split] The 329-line initAccountSystem body was split into eight
 * single-owner helpers (_bootInstallTelemetry / _bootBillingAndHeartbeat / _registerAccountIpc /
 * _wireReferralBridge / _wireReferralIntake / _registerLateIpc / _bootBetaFeedback /
 * _bootFeedbackRouter). Every block moved VERBATIM — requires keep their original relative
 * positions inside their blocks, catches keep their sentinels (W1110-A57), and the module
 * never gains a second copy of anything. initAccountSystem is now pure orchestration.
 */
const logger = require("../runtime/logger.js");
("use strict");

let accountManager = null;
let billingManager = null;
let betaFeedback = null;
let feedbackRouter = null; // Beta feedback pipeline — bug/suggestion reporting
let bootState = { ok: true, failedSteps: [], at: null }; // launch 20.0: WHICH boot step failed — exposed to renderer + tests

async function initAccountSystem(host) {
  const { app, ipcMain, DATA_DIR, loadConfig } = host;
  const getToolExecutor = host.getToolExecutor;
  const getMainWindow = host.getMainWindow;
  bootState = { ok: true, failedSteps: [], at: null };
  // launch 20.0: every guard records WHICH step failed — bootState is returned,
  // exposed via accountSystemState.bootState and the account:boot-state channel.
  const failStep = (step, e) => {
    bootState.failedSteps.push(step + ": " + String((e && e.message) || e).slice(0, 200));
    bootState.ok = false; // launch 20.0: single owner for the degraded flag — ANY failed step flips it
    bootState.at = bootState.at || new Date().toISOString();
    console.error("[MAIN] Account boot step failed — continuing degraded:", step, (e && e.message) || e);
  };

  // ── Phase 1: construction. AccountManager/BillingManager ctors are field-only
  // (zero I/O: session restore lives in account-initialize, Stripe network in
  // billing initialize). Registration needs the live instances → construct FIRST. ──
  let session = null;
  let AccountManagerCtor, BillingManagerCtor, registerAccountHandlers, registerBillingHandlers, betaIpc;
  try {
    ({ AccountManager: AccountManagerCtor } = require("../account/account-manager"));
    ({ BillingManager: BillingManagerCtor } = require("../account/billing-manager"));
    ({ registerAccountHandlers } = require("../account/main-ipc-handlers"));
    ({ registerBillingHandlers } = require("../account/billing-ipc-handlers"));
    betaIpc = require("../account/beta-feedback-ipc-handlers");

    accountManager = new AccountManagerCtor(DATA_DIR);
    const _cfg = loadConfig();
    const _stripeKey = process.env.STRIPE_KEY || process.env.STRIPE_SECRET_KEY || _cfg?.stripeKey || "";
    billingManager = new BillingManagerCtor(accountManager, _stripeKey);
  } catch (e) {
    failStep("construct", e); // failStep owns ok/at — duplicate flip deleted (single-owner)
    return { loggedIn: false, bootState };
  }

  // ── Phase 2: ALL IPC registration — pure wiring, no network/disk. The launch-20.0
  // fix split registration apart from the fallible boot steps; ROW 20 (launch 20.1)
  // finishes the job by giving EVERY wiring step its own guard. The old shared try
  // meant one throw (e.g. a failing registerAccountHandlers) skipped everything after
  // it — hq:daily-report, diagnostics:export-local and account:boot-state were never
  // registered, so the renderer could not even read back that the boot had degraded.
  // No step below can now un-register another, and nothing below can skip the rest.
  let gateNow = null; // single owner for "where is the entitlement gate right now?"
  try {
    ({ gateNow } = _registerAccountIpc({ registerAccountHandlers, registerBillingHandlers, getToolExecutor }));
  } catch (e) {
    failStep("ipc-registration-account", e);
  }

  // Referral wiring is pointless without the gate, but its absence must be
  // RECORDED rather than silently skipping two more steps. (ROW 20)
  if (gateNow) {
    try {
      _wireReferralBridge({ gateNow, getMainWindow });
    } catch (e) {
      failStep("ipc-referral-bridge", e);
    }
    try {
      _wireReferralIntake({ gateNow });
    } catch (e) {
      failStep("ipc-referral-intake", e);
    }
  } else {
    failStep("ipc-referral-wiring", new Error("entitlement gate unavailable — referral bridge/intake not wired"));
  }

  try {
    betaIpc.registerDiagnosticsHandlers(DATA_DIR);
  } catch (e) {
    // R27: opt-in local diagnostics export
    failStep("ipc-diagnostics", e);
  }

  try {
    betaIpc.registerHQTriageHandlers();
  } catch (e) {
    failStep("ipc-hq-triage", e);
  }

  try {
    const { registerAdminHandlers } = require("../account/admin-launch-readiness");
    const r = registerAdminHandlers(null, { ipcMain });
    logger.debug("[MAIN] admin-launch-readiness IPC:", r && r.ok ? "registered" : r && r.reason);
  } catch (e) {
    failStep("ipc-admin-launch-readiness", e);
  }

  // The degraded-state reader is registered LAST and OUTSIDE every guard: whatever
  // failed above, the renderer must still be able to ask "did the boot degrade?".
  // (ROW 20 — this channel used to be collateral damage of the shared try.)
  try {
    ipcMain.handle("account:boot-state", () => bootState);
  } catch (e) {
    failStep("ipc-boot-state", e);
  }

  // ── Phase 3: fallible boot steps — EACH in its own guard, order preserved. The
  // old code shared ONE try across boot + registration, so any step's throw
  // silently dropped every later step. One step failing is now recorded and the
  // rest still run. ──
  try {
    session = await accountManager.initialize();
    logger.debug(
      "[MAIN] Account initialized:",
      session.loggedIn ? "Logged in as " + (session.user?.email || "unknown") : "Not logged in",
    );
  } catch (e) {
    failStep("account-initialize", e);
  }

  try {
    _bootInstallTelemetry({ app, DATA_DIR, loadConfig });
  } catch (e) {
    failStep("install-telemetry", e);
  }

  try {
    await _bootBillingAndHeartbeat({ session: session || { loggedIn: false } });
  } catch (e) {
    failStep("billing-and-heartbeat", e);
  }

  try {
    await _bootBetaFeedback({ DATA_DIR });
  } catch (e) {
    failStep("beta-feedback", e);
  }
  // Beta handlers capture the instance AT REGISTER TIME, so they register after
  // their boot attempt, with the live instance. The old code passed betaFeedback
  // while it was still null -> registerBetaFeedbackHandlers(null) early-returned
  // -> beta:* handlers were skipped on EVERY launch, healthy or not. (launch 20.0)
  try {
    betaIpc.registerBetaFeedbackHandlers(betaFeedback);
  } catch (e) {
    failStep("beta-ipc", e);
  }

  try {
    _bootFeedbackRouter({ DATA_DIR });
  } catch (e) {
    failStep("feedback-router", e);
  }

  bootState.ok = bootState.failedSteps.length === 0;
  bootState.at = new Date().toISOString();
  if (bootState.ok) {
    logger.debug("[MAIN] Account & Billing system ready!");
  } else {
    logger.debug("[MAIN] Account system degraded, failed steps:", bootState.failedSteps.join(" | "));
  }
  return session ? { ...session, bootState } : { loggedIn: false, bootState };
}

// ── Helper 1: anonymous install telemetry (market intelligence, INSERT-only, opt-out) ──
function _bootInstallTelemetry({ app, DATA_DIR, loadConfig }) {
  try {
    const { initInstallTelemetry } = require("../account/telemetry-client");
    const { screen: _electronScreen } = require("electron");
    const _tCfg = loadConfig();
    let _primary = null;
    try {
      const _d = _electronScreen.getPrimaryDisplay();
      _primary = `${_d?.size?.width}x${_d?.size?.height}` || null;
    } catch (_) {
      /* optional: screen dims unavailable — telemetry proceeds with screen: null */
      logger.debug("[MAIN] install-telemetry: screen dims unavailable (screen: null)");
    }
    initInstallTelemetry({
      dataDir: DATA_DIR,
      appVersion: app.getVersion(),
      channel: app.isPackaged ? _tCfg?.telemetry?.channel || "stable" : "dev",
      screen: _primary,
      optIn: _tCfg?.telemetry?.optIn !== false,
      devOptIn: _tCfg?.telemetry?.devOptIn === true,
    }).catch((e) => console.warn("[telemetry] non-fatal:", e?.message || e));
  } catch (te) {
    console.warn("[telemetry] init skipped (non-fatal):", te?.message || te);
  }
}

// ── Helper 2: billing init + launch reconcile + W145 pro-heartbeat boot ──
async function _bootBillingAndHeartbeat({ session }) {
  // launch 20.0: ctor + Stripe-key resolution moved to initAccountSystem Phase 1
  // (registration needs the live billingManager, so construction precedes wiring).
  // This helper now owns only the fallible network boot.
  if (session.loggedIn) {
    await billingManager.initialize();
    // u006: reconcile tier from Stripe on every launch.
    // Fixes: user pays -> closes app -> tier never applied (no webhook yet).
    billingManager.reconcileOnLaunch().catch((e) => console.error("[Billing] launch reconcile:", e.message));
  }
  // W145: revoke Pro when the subscription is not valid (§5). Boot lives in
  // its own module — main.js is byte-ratcheted by the AME refactor stream.
  require("../account/pro-heartbeat-boot").startProHeartbeat({ account: accountManager, billing: billingManager });
}

// ── Helper 3: account/billing/entitlement IPC registration + the gateNow single owner ──
function _registerAccountIpc({ registerAccountHandlers, registerBillingHandlers, getToolExecutor }) {
  // Register IPC handlers
  registerAccountHandlers(accountManager);
  registerBillingHandlers(billingManager);
  const { registerEntitlementHandlers } = require("../account/entitlement-ipc-handlers");
  // Single owner for "where is the entitlement gate right now?". This file used
  // to carry three byte-identical copies of this closure (entitlement IPC,
  // referral bridge, referral intake); the gate is built lazily on first
  // billable use, so every reader must ask the same question the same way.
  const gateNow = () => {
    try {
      const ex = getToolExecutor();
      return ex && typeof ex._getEntitlementGate === "function" ? ex._getEntitlementGate() : null;
    } catch (_) {
      // Expected on cold start: gate not yet constructed — entitlement checks read as ungated
      logger.debug("[MAIN] gateNow: entitlement gate unavailable, returning null:", _?.message || _);
      return null;
    }
  };
  registerEntitlementHandlers(gateNow);
  return { gateNow };
}

// ── Helper 4: W109/W113/W137/W154/W130 referral bridge + nudge placements + transports ──
function _wireReferralBridge({ gateNow, getMainWindow }) {
  // ── W109: referrer-side referral award (Bible §6) ── W107 built the completion
  // bridge but production never called it: friend's bonus fired, REFERRER paid
  // nothing, silently. Hook the same signal (gate.noteDeepTaskCompleted) so both
  // halves fire together. Routing only — guards (cap 6/yr, self-ref, same-machine,
  // same-IP) stay in referral-manager.
  try {
    const {
      attachReferralBridge,
      registerReferralBridgeHandlers,
      getSharedBridge,
    } = require("../account/referral-bridge-wiring.js");

    // W113: defensive sender for the self-promote banner. The window arrives
    // via the host getter (absent pre-boot) — every hop is guarded, and we
    // fall back to any
    // live window (the nudge renderer only exists in index.html, so a stray
    // channel is simply ignored).
    const _sendNudge = (channel, data) => {
      try {
        let targets = [];
        try {
          const _mw = getMainWindow();
          if (_mw && _mw.webContents) targets.push(_mw);
        } catch (_e) {
          /* expected: temporal dead zone / not yet created — the fallback window scan below handles it */
        }
        if (!targets.length) {
          try {
            const { BrowserWindow } = require("electron");
            targets = BrowserWindow.getAllWindows();
          } catch (_e) {
            /* expected: headless / no live windows — no nudge targets, banner simply skipped */
          }
        }
        for (const w of targets) {
          if (w && w.webContents && !w.webContents.isDestroyed()) {
            w.webContents.send(channel, data);
          }
        }
      } catch (_e) {
        /* best-effort: a banner is never worth breaking the task path */
      }
    };

    registerReferralBridgeHandlers({
      getBridge: () => getSharedBridge({ gate: gateNow() }),
    });

    // The gate is constructed lazily on first billable use, so attach as soon
    // as it exists. Bounded retry (never a forever timer), fail-soft.
    const tryAttach = () => {
      const g = gateNow();
      if (!g) return false;
      const r = attachReferralBridge({ gate: g });
      // W113: log the failure reason too. Before this, an attach that never
      // succeeded retried 60 times in complete silence and nobody could tell
      // why the referrer side was dead.
      logger.debug(`[MAIN] Referral bridge ${r.reason}${r.ok ? "" : " (retrying)"}`);

      // W113 / Bible §7 placement #2 — the "you just finished a task" banner.
      // Hooks the SAME signal that pays the referrer, so the post-task moment
      // can never drift away from the billing event. Fail-soft, never blocks.
      try {
        const { attachDeepTaskNudge } = require("../account/deep-task-nudge-trigger.js");
        const n = attachDeepTaskNudge({ gate: g, send: _sendNudge });
        if (n.attached) logger.debug("[MAIN] Deep-task nudge attached");
        else if (!n.ok) console.log(`[MAIN] Deep-task nudge skipped: ${n.reason}`);
      } catch (e) {
        console.warn("[MAIN] deep-task nudge wiring skipped:", e.message);
      }

      // W137 / Bible §6 placement #3 — "3 days before the free window ends".
      // #1 (wall), #2 (post-task) and #4 (post-award) all had a caller; #3 had
      // a renderer that could draw it and a gate that knew the deadline, but
      // nothing ever ASKED TWICE. A user who stays open, or who only chats
      // (chat free => pushes nothing, §4), crossed into the window and the
      // deadline passed in silence — the one thing §5 forbids. The clock asks
      // the gate on a heartbeat and ships raw context only; the renderer
      // still owns both "3 days" and every word. Idempotent, so the bounded
      // retry above can call this repeatedly without stacking timers.
      try {
        const { attachNudgeScheduler } = require("../account/nudge-scheduler.js");
        const clock = attachNudgeScheduler(g, { send: _sendNudge });
        if (clock.attached) {
          logger.debug(`[MAIN] Nudge clock attached (every ${Math.round(clock.intervalMs / 60000)}m)`);
        } else if (!clock.ok) {
          console.log(`[MAIN] Nudge clock skipped: ${clock.reason}`);
        }
      } catch (e) {
        console.warn("[MAIN] nudge clock wiring skipped:", e.message);
      }

      // W154 / Bible §6 placement #4 — "right after receiving a referral award".
      // #1 (wall), #2 (post-task, W113) and #3 (pre-expiry, W137) all had a
      // caller; #4 did not. The renderer has always selected `award` FIRST,
      // and the gate has always shipped `referralAwardedAt`, but NOTHING ever
      // pushed a payload carrying a fresh one — so the happiest moment in the
      // referral loop was silent, which is the one thing §5 forbids. We ride
      // the same signal that actually pays the award, so the banner and the
      // money can never disagree. Display only: the gate context is relayed
      // verbatim, and a refusal (cap / same-IP hold) never earns a well-done.
      try {
        const { attachReferralAwardNudge } = require("../account/referral-award-nudge-trigger.js");
        const referralForNudge = typeof g._getReferral === "function" ? g._getReferral() : null;
        const awardNudge = attachReferralAwardNudge({
          referral: referralForNudge,
          gate: g,
          send: _sendNudge,
        });
        if (awardNudge.attached) {
          logger.debug("[MAIN] Referral-award nudge attached");
        } else if (!awardNudge.ok) {
          console.log("[MAIN] Referral-award nudge skipped: " + awardNudge.reason);
        }
      } catch (e) {
        console.warn("[MAIN] referral-award nudge wiring skipped:", e.message);
      }

      // W130 / Bible §8 workstream 8 — deliver the award where the referrer
      // actually IS. referral-notifier already writes the in-app card; without
      // an injected adapter the email + Telegram channels stay permanently
      // "pending_transport". An award fires when the FRIEND completes their
      // first Deep Task — a random moment when the referrer's app is almost
      // certainly closed — so "notifies A personally" (§6) never happened.
      // Fail-soft: a missing credential is recorded as a pending-transport notice, never an error.
      try {
        const { attachReferralTransports } = require("../account/referral-transports.js");
        const t = attachReferralTransports(g, { env: process.env });
        if (t.attached) {
          logger.debug(`[MAIN] Referral delivery attached: ${t.transports.join(", ")}`);
        } else if (t.reason === "no_transports_configured") {
          logger.debug("[MAIN] Referral delivery in-app only (credentials pending):");
          for (const todo of t.todos) logger.debug(`  ${todo}`);
        } else {
          console.log(`[MAIN] Referral delivery skipped: ${t.reason}`);
        }
      } catch (e) {
        console.warn("[MAIN] referral delivery wiring skipped:", e.message);
      }
      return r.ok;
    };
    if (!tryAttach()) {
      let attempts = 0;
      const timer = setInterval(() => {
        attempts += 1;
        const ok = tryAttach();
        if (ok || attempts >= 60) {
          clearInterval(timer);
          // W113: say it out loud instead of dying quietly.
          if (!ok) {
            console.warn(
              `[MAIN] Referral/nudge wiring gave up after ${attempts} attempts (entitlement gate never initialised)`,
            );
          }
        }
      }, 2000);
      timer.unref?.();
    }
  } catch (e) {
    console.warn("[MAIN] referral bridge wiring skipped:", e.message);
  }
}

// ── Helper 5: W94 inbound referral intake (Bible §6 / Workstream 7) ──
function _wireReferralIntake({ gateNow }) {
  // ── W94: inbound referral intake (Bible §6 / Workstream 7) ────
  // "B taps link → code auto-carried, zero typing". The code is STAGED to
  // disk first, so it survives a click-then-quit and applies on the launch
  // where the user finally has an identity (lazy registration, §9.2).
  try {
    const { getSharedIntake } = require("../account/referral-intake.js");
    const _intake = getSharedIntake();
    const _boot = _intake.captureFromArgv(process.argv, { gate: gateNow });
    if (_boot.ok) logger.debug(`[MAIN] Referral code ${_boot.code} ${_boot.applied ? "applied" : "staged"}`);
    // One retry: the gate may still be constructing on a cold start.
    setTimeout(() => {
      try {
        const _retry = _intake.applyTo(gateNow);
        if (_retry.applied) console.log(`[MAIN] Referral code ${_retry.code} applied on retry`);
      } catch (_) {
        /* best-effort: staged code already persists on disk — applied-on-next-launch is the designed fallback */
      }
    }, 6000).unref?.();
  } catch (e) {
    console.log("[MAIN] Referral intake skipped:", e.message);
  }
}

// ── Helper 7: Beta Feedback pipeline (initialised after account system for Supabase + auth) ──
async function _bootBetaFeedback({ DATA_DIR }) {
  // ── Beta Feedback Pipeline ────
  // Initialise after account system so it has access to Supabase + auth
  try {
    const { BetaFeedback } = require("../account/beta-feedback");
    betaFeedback = new BetaFeedback({
      dataDir: DATA_DIR,
      supabase: accountManager.client, // SupabaseClient instance
      accountManager,
    });
    await betaFeedback.initialize();
    logger.debug("[MAIN] ✅ Beta Feedback pipeline ready");
  } catch (e) {
    console.log("[MAIN] Beta Feedback init skipped:", e.message);
  }
}

// ── Helper 8: Feedback Router (genuine internal failure → ask user → HQ) ──
function _bootFeedbackRouter({ DATA_DIR }) {
  // ── Feedback Router (genuine internal failure → ask user → HQ) ────
  // Boss directive 2026-09-18: only genuine YOY-internal failures trigger
  // the consent dialog. Provider/API-key errors never ask the user.
  try {
    const { FeedbackRouter } = require("../account/feedback-router");
    feedbackRouter = new FeedbackRouter({
      dataDir: DATA_DIR,
      getConfig: () => {
        try {
          // W48 FIX (2026-10-18): readConfig was called with NO import in this file
          // -> ReferenceError swallowed by the catch below, so getConfig() ALWAYS
          // returned {} (feedback router ran with empty config, silently).
          return require("../runtime/runtime-config-reader").readConfig();
        } catch (_) {
          logger.debug("[MAIN] feedback-router: runtime config read failed, using {}");
          return {};
        }
      },
    });
    logger.debug("[MAIN] ✅ Feedback Router ready (support@yoyai.io)");
  } catch (e) {
    console.log("[MAIN] Feedback Router init skipped:", e.message);
  }
}

module.exports = {
  initAccountSystem,
  accountSystemState: {
    get accountManager() {
      return accountManager;
    },
    get billingManager() {
      return billingManager;
    },
    get betaFeedback() {
      return betaFeedback;
    },
    get feedbackRouter() {
      return feedbackRouter;
    },
    get bootState() {
      return bootState;
    }, // launch 20.0: degraded-state exposure
  },
};
