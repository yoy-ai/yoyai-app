// === AME Cycle 51 - src/tools/cdp-session.js ==============================
// Lineage: byte-verbatim three-zone extraction from src/tools/cdp-browser.js
//   @ pin 1fc4a6ae (C50 final - launch family extracted, blueprint part 1).
//   Part 2 of 4 per specs/cdp-browser-accessor-spec.md.
// Zone 1: getCDP (lazy chrome-remote-interface require behind C45 seam).
// Zone 2: getCDPClient (target pin/bind + Page/Runtime/DOM enable + native
//   JS dialog auto-dismiss) with its CDP Connection Management banner.
// Zone 3: teardown - disconnect (session reset incl. W30 escalation state)
//   + closeCDP (Chrome process-group kill, fire-and-forget safe).
// Purity: zero head-side helper refs. Deps: logger + cdp-state (C45 seam) +
//   cdp-launch (C50: CDP_PORT/isCDPPortOpen/ensureChromeWithDebug).
// Consumers: cdp-browser.js (destructure; disconnect/closeCDP re-exported,
//   30-export surface unchanged). Round-trip: pieces byte-equal at surgery.

const logger = require("../runtime/logger.js");
const cdpState = require("./cdp-state"); // AME C45 - accessor seam
const { CDP_PORT, isCDPPortOpen, ensureChromeWithDebug } = require("./cdp-launch"); // AME C50 - port + launch infrastructure

// [P0 FIX 2026-10-28] CDP_HOST was referenced by the browser-level /json/version
// probe below but never declared (cdp-launch exports only CDP_PORT et al), so
// the Target.* watcher rejected with ReferenceError instead of connecting.
// Chrome DevTools is loopback-only by design.
const CDP_HOST = "127.0.0.1";

// [LaneB 2026-11-10 §5] CDP teardown failures must be visible — silent
// close/kill failures hide browser-process leaks across restarts.
let _disconnectCloseErrors = 0;
let _disconnectCloseWarned = false;
let _killGroupFallbackErrors = 0;
let _killGroupFallbackWarned = false;

// Lazy-load chrome-remote-interface (optional dependency) — [AME C45] CDP module ref behind cdp-state seam
async function getCDP() {
  const CDP = cdpState.get("CDP");
  if (CDP) return CDP;
  try {
    cdpState.set("CDP", require("chrome-remote-interface"));
    return cdpState.get("CDP");
  } catch (_) {
    return null;
  }
}

// ── CDP Connection Management ─────────────────────────────────────────────────

// [AME C45] mutable session state (_client/_activeTargetId/_profileModeOverride/
// _loginEscalated/_cdpPage/_cdpRuntime/_cdpDOM/_cdpInput) moved behind the
// cdp-state.js accessor seam. W30 semantics preserved: profile override switches
// isolated → real-profile without touching the user's config file, is cleared by
// disconnect(), and never persists to disk.

async function getCDPClient() {
  const _activeTargetId = cdpState.get("_activeTargetId");
  const _client = cdpState.get("_client");
  if (_client) return _client;

  const cdp = await getCDP();
  if (!cdp) {
    return { error: "chrome-remote-interface not installed. Run: npm install chrome-remote-interface" };
  }

  // Ensure Chrome is running with debug port — single launch, never per-probe
  if (!(await isCDPPortOpen())) {
    const launch = await ensureChromeWithDebug();
    if (!launch.ok && !launch.alreadyRunning) return { error: launch.error };
  }

  try {
    // List available targets
    const targets = await cdp.List({ port: CDP_PORT });
    const pages = targets.filter((t) => t.type === "page");
    // Tab targeting: honour the explicitly-pinned tab while it is still
    // alive; otherwise fall back to the first page target. Without this the
    // singleton always bound to tab #1 and silently drove the wrong tab.
    const pageTarget = (_activeTargetId && pages.find((t) => t.id === _activeTargetId)) || pages[0];

    // Single bind owner: reuse the live page target, or open one when none exists.
    const bindTarget = pageTarget || (await cdp.New({ port: CDP_PORT }));
    cdpState.set("_client", await cdp({ target: bindTarget, port: CDP_PORT }));

    const { Page, Runtime, DOM, Input } = cdpState.get("_client");
    cdpState.set("_cdpPage", Page);
    cdpState.set("_cdpRuntime", Runtime);
    cdpState.set("_cdpDOM", DOM);
    cdpState.set("_cdpInput", Input);

    await Promise.all([Page.enable(), Runtime.enable(), DOM.enable()]);

    // [R2 2026-10-17] attach-outcome memory: a later call can tell whether the
    // last attach failed with tabs open (→ open a NEW tab instead of reusing a
    // stale target id). Presentation-layer only; never gates the attach.
    try {
      require("./cdp-session-store").recordAttach({
        ok: true,
        port: CDP_PORT,
        targetId: pageTarget ? pageTarget.id : "new-tab",
      });
    } catch (_) {
      /* best-effort — attach already succeeded */
    }

    // ── Auto-dismiss native JS dialogs (alert / confirm / beforeunload) ──────
    // A Chrome "Leave site?" beforeunload modal blocks AppleScript Apple-Events
    // JavaScript ENTIRELY (every execute_js/get_text throws an opaque error with
    // no hint of the real cause — cost ~15 min of misdiagnosis on E4/E5).
    // CDP is out-of-process, so it can see and clear the dialog itself.
    try {
      // [G14 fd 2026-11-11] tiered dialog policy — beforeunload no longer a
      // blanket accept:true. CDP lane default stays LEAVE (legacy-compat);
      // CDP_BEFOREUNLOAD_POLICY=stay protects unsaved state. In-function
      // require keeps the r53 G7 top-level dep contract exact.
      let decideDialogAction = null;
      try {
        ({ decideAction: decideDialogAction } = require("./cdp-dialog-policy"));
      } catch (e) {
        logger?.warn?.(`[dialog-policy] module load failed (non-fatal): ${e?.message || e}`);
      }
      Page.javascriptDialogOpening(({ type, message } = {}) => {
        const decision = decideDialogAction
          ? decideDialogAction(type, process.env.CDP_BEFOREUNLOAD_POLICY)
          : { accept: true, reason: "policy module unavailable - legacy accept" };
        logger?.warn?.(
          `[cdp] auto-dismissed ${type || "js"} dialog (${decision.reason}): ${String(message || "").slice(0, 120)}`,
        );
        Page.handleJavaScriptDialog({ accept: decision.accept }).catch((e) =>
          logger?.warn?.(`[cdp] handleJavaScriptDialog failed (dialog may persist): ${e?.message || e}`),
        );
      });
    } catch (e) {
      // W50: an armed-but-broken dialog lane is silent misdiagnosis fuel
      logger?.warn?.(`[cdp] dialog auto-dismiss unavailable (non-fatal): ${e?.message || e}`);
    }

    // [P1 Popup Guardian -- BOSS DIRECTIVE 2026-10-19] arm the browser-level
    // watcher. NON-BLOCKING by design: the guardian watches automation, it must
    // never gate it (every internal failure is swallowed + logged).
    ensurePopupGuardian().catch((e) =>
      logger?.warn?.(`[popup-guardian] wiring failed (non-fatal): ${e?.message || e}`),
    );

    // [P0 Cookie Banner Sentinel -- BOSS DIRECTIVE 2026-10-19, AME C75] arm the
    // page-level loadEventFired watcher -> auto-dismiss cookie/consent banners
    // (reject-first, minimal-accept last resort). Same discipline as the
    // guardian: NON-BLOCKING, must never gate automation. In-function require:
    // keeps the r53 G7 top-level dep contract exact (logger/cdp-state/cdp-launch)
    // and a failed module load can never break the connection itself.
    let wireCookieBannerSentinel = null;
    try {
      ({ wireCookieBannerSentinel } = require("./cdp-cookie-banner"));
    } catch (e) {
      // W50: log, never swallow — a failed sentinel load must be visible
      logger?.warn?.(`[cookie-banner] module load failed (non-fatal): ${e?.message || e}`);
    }
    if (typeof wireCookieBannerSentinel === "function") {
      wireCookieBannerSentinel().catch((e) =>
        logger?.warn?.(`[cookie-banner] wiring failed (non-fatal): ${e?.message || e}`),
      );

      // [BU-gap U8] G10 CDP-level domain guard — DEFAULT OFF, opt-in env
      // YOY_CDP_DOMAIN_GUARD="block:..."|"allow:...". Same NON-BLOCKING
      // discipline as the guardian + banner: arm fire-and-forget with a warn;
      // a failed arm never breaks the connection. Fail-open per request.
      try {
        const { armIfEnabled } = require("./cdp-domain-guard");
        armIfEnabled(cdpState.get("_client")).catch((e) =>
          logger?.warn?.(`[cdp-domain-guard] arm failed (non-fatal): ${e?.message || e}`),
        );
      } catch (e) {
        logger?.warn?.(`[cdp-domain-guard] module load failed (non-fatal): ${e?.message || e}`);
      }
    }

    // [U3 Popup Dispatcher -- BOSS APPROVED 2026-11-11 14:10, phi1-phi5 batch]
    // arm the unified popup pipeline (classify -> route -> verify) alongside
    // the cookie-banner sentinel. Same discipline as guardian + banner:
    // NON-BLOCKING, must never gate automation. Idempotent behind the banner's
    // _sentinelAlive guard, so a double-arm is a safe no-op.
    let wirePopupDispatcher = null;
    try {
      ({ wireSentinel: wirePopupDispatcher } = require("./popup-dispatcher"));
    } catch (e) {
      logger?.warn?.(`[popup-dispatcher] module load failed (non-fatal): ${e?.message || e}`);
    }
    if (typeof wirePopupDispatcher === "function") {
      wirePopupDispatcher().catch((e) =>
        logger?.warn?.(`[popup-dispatcher] wiring failed (non-fatal): ${e?.message || e}`),
      );
    }

    return cdpState.get("_client");
  } catch (e) {
    cdpState.set("_client", null);
    return { error: `CDP connection failed: ${e.message}` };
  }
}

// -- Popup Guardian (P1 -- BOSS DIRECTIVE 2026-10-19) --------------------------
// Eric/Brian/Grace hit this 4x: automation clicks a link, the site opens a NEW
// window/tab (ads, OAuth popups, print windows) and the flow silently derails
// because the page-level singleton never sees it. The guardian is a separate
// BROWSER-level CDP session listening on Target.targetCreated:
//   new page target -> classify -> garbage (high-confidence ad/popup pattern)
//   -> Target.closeTarget + log report; anything else -> log report only.
// Shields (destructive misfires are worse than missed popups):
//   1. baseline shield -- targets that existed before arming are NEVER acted on
//      (Chrome replays targetCreated for existing tabs after setDiscoverTargets)
//   2. active-tab shield -- the pinned automation tab is NEVER closed
//   3. conservative classifier -- only unambiguous ad-server/popup patterns
//      count as garbage; utm_ params etc are deliberate marketing URLs, left open

const _POPUP_BLANK_RE = /^(about:blank|chrome-error:\/\/)$/i;
const _POPUP_GARBAGE_URL_RE = [
  // high-confidence ad-server hostnames
  /(doubleclick|googlesyndication|adservice|adserver|taboola|outbrain|criteo|popads|popcash)\./i,
  // explicit ad path segments, anchored so banner-admin/advertise-with-us cannot match
  /\/(popunder|popup[_-]?ad|banner[_-]?ad|interstitial[_-]?ad)([\/?#]|$)/i,
  // ads?.example.com style dedicated ad hosts
  /^https?:\/\/ads?[0-9]*\./i,
];

async function ensurePopupGuardian() {
  const existing = cdpState.get("_popupGuardian");
  if (existing) return existing;
  const cdp = await getCDP();
  if (!cdp) return { error: "chrome-remote-interface not installed" };
  try {
    if (!(await isCDPPortOpen())) {
      // Chrome not running: nothing to watch. Bind lazily on a later call.
      return { skipped: "chrome not running" };
    }
    // Browser-level ws URL from /json/version -- Target.* domain events only
    // arrive on a browser-level session, never on the page-level singleton.
    const info = await new Promise((resolve) => {
      const req = require("http").get(
        { host: CDP_HOST, port: CDP_PORT, path: "/json/version", timeout: 2000 },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              logger?.warn?.(`[popup-guardian] /json/version non-JSON: ${e?.message || e}`);
              resolve(null);
            }
          });
        },
      );
      req.on("error", () => resolve(null));
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
    });
    if (!info || !info.webSocketDebuggerUrl) return { skipped: "no browser debugger url" };
    const browserSession = await cdp({ target: info.webSocketDebuggerUrl, port: CDP_PORT });

    // Shield 1: snapshot pre-existing targets BEFORE subscribing, so the
    // setDiscoverTargets replay burst cannot misfire on the user's own tabs.
    const baseline = new Set();
    try {
      const { targetInfos } = await browserSession.Target.getTargets();
      for (const t of targetInfos || []) baseline.add(t.targetId);
    } catch (e) {
      // replay risk if this fails: classifier + active-tab shield still guard
      logger?.warn?.(`[popup-guardian] baseline snapshot failed: ${e?.message || e}`);
    }

    // Without setDiscoverTargets Chrome sends NO targetCreated events on this
    // session -- the guardian would be a silent no-op (worse than an error).
    await browserSession.Target.setDiscoverTargets({ discover: true });

    let createdCount = 0;
    browserSession.Target.targetCreated(async (ev) => {
      try {
        const ti = ev?.targetInfo || {};
        if (ti.type !== "page") return;
        const url = String(ti.url || "");
        if (!url || _POPUP_BLANK_RE.test(url)) return; // blank placeholders
        if (baseline.has(ti.targetId)) return; // shield 1: pre-existing tab
        createdCount++;
        const isActiveTab = ti.targetId === cdpState.get("_activeTargetId"); // shield 2
        const garbage = !isActiveTab && _POPUP_GARBAGE_URL_RE.some((re) => re.test(url));
        const label = isActiveTab ? "active-tab-shielded" : garbage ? "garbage-popup" : "new-target";
        logger?.info?.(
          `[popup-guardian] ${label} target#${ti.targetId} "${String(ti.title || "").slice(0, 80)}" ${url.slice(0, 160)}${garbage ? " -> auto-closed" : " -> reported (left open)"}`,
        );
        if (garbage) {
          try {
            await browserSession.Target.closeTarget({ targetId: ti.targetId });
          } catch (e) {
            logger?.warn?.(`[popup-guardian] closeTarget failed: ${e?.message || e}`);
          }
        }
      } catch (e) {
        // guardian never throws into the CDP transport -- but the failure is logged
        logger?.warn?.(`[popup-guardian] handler error (isolated): ${e?.message || e}`);
      }
    });

    const guard = {
      session: browserSession,
      get createdCount() {
        return createdCount;
      },
    };
    cdpState.set("_popupGuardian", guard);
    logger?.info?.("[popup-guardian] browser-level Target.targetCreated watcher armed");
    return guard;
  } catch (e) {
    logger?.warn?.(`[popup-guardian] arm failed (non-fatal): ${e?.message || e}`);
    return { error: `guardian arm failed: ${e?.message || e}` };
  }
}

// ── Cleanup ───────────────────────────────────────────────────────────────────

async function disconnect() {
  const _client = cdpState.get("_client");
  if (_client) {
    try {
      await _client.close();
    } catch (err) {
      _disconnectCloseErrors += 1;
      if (!_disconnectCloseWarned) {
        _disconnectCloseWarned = true;
        logger.warn(
          `[cdp] client.close() failed during disconnect (${err && err.message ? err.message : err}); further failures counted silently.`,
        );
      }
    }
    cdpState.set("_client", null);
    cdpState.set("_cdpPage", null);
    cdpState.set("_cdpRuntime", null);
    cdpState.set("_cdpDOM", null);
    cdpState.set("_cdpInput", null);
    // [BU-gap U8] disarm the domain guard on teardown (session-scoped).
    try {
      require("./cdp-domain-guard").disarm();
    } catch (e) {
      // [BU-gap U8 ratchet] bounded statement — one-shot warn, teardown proceeds
      logger?.warn?.(`[cdp-domain-guard] disarm failed (non-fatal): ${e?.message || e}`);
    }
  }
  // [P1 Popup Guardian] tear the browser-level watcher down BEFORE the client:
  // it holds its own websocket to the same Chrome. Fire-and-forget close (the
  // guardian must never block teardown), state always cleared.
  const guardian = cdpState.get("_popupGuardian");
  if (guardian?.session) {
    try {
      guardian.session.close?.();
    } catch (e) {
      logger?.warn?.(`[popup-guardian] session close during teardown: ${e?.message || e}`);
    }
    cdpState.set("_popupGuardian", null);
  }
  // [W30-LOGIN-ESCALATE 2026-10-17] Reset session-scoped escalation state so a
  // FUTURE navigate (new task, new day) can escalate again if needed. The
  // override never persists to disk — next launch starts from the user's config.
  cdpState.set("_profileModeOverride", null);
  cdpState.set("_loginEscalated", false);
}

// Kill the detached Chrome process tree launched by launchChromeWithDebug().
// Chrome spawns a full process tree (browser + GPU + renderer + network + utility).
// Because it was spawned with { detached: true }, the whole tree lives in its own
// process group — we must signal the group (negative PID), not just the parent,
// otherwise Chrome's children (renderer/GPU/utility) leak and survive YOY restarts.
async function closeCDP() {
  const _chromeProcess = cdpState.get("_chromeProcess");
  // Kill the Chrome process group SYNCHRONOUSLY first — this function is called
  // fire-and-forget from before-quit, so the SIGTERM must land before any await,
  // otherwise the app can exit before Chrome is signaled (leak survives restart).
  const pid = _chromeProcess?.pid;
  const killGroup = (sig) => {
    if (!pid) return;
    try {
      process.kill(-pid, sig);
    } catch (_) {
      try {
        if (_chromeProcess && !_chromeProcess.killed) _chromeProcess.kill(sig);
      } catch (err) {
        _killGroupFallbackErrors += 1;
        if (!_killGroupFallbackWarned) {
          _killGroupFallbackWarned = true;
          logger.warn(
            `[cdp] process-group kill AND direct kill both failed (${err && err.message ? err.message : err}) — chrome process may leak; further failures counted silently.`,
          );
        }
      }
    }
  };
  if (pid) {
    killGroup("SIGTERM");
    const forceTimer = setTimeout(() => {
      killGroup("SIGKILL");
      cdpState.set("_chromeProcess", null);
    }, 2000);
    if (forceTimer.unref) forceTimer.unref();
  }
  cdpState.set("_chromeProcess", null);
  // Close the CDP websocket client (async) after the process is signaled.
  await disconnect();
}

module.exports = {
  getCDP,
  getCDPClient,
  ensurePopupGuardian,
  disconnect,
  closeCDP,
  __laneBCounters: () => ({
    disconnectClose: _disconnectCloseErrors,
    killGroupFallback: _killGroupFallbackErrors,
  }),
};
