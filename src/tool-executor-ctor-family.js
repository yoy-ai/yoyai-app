// [AME u647] ctor-init family — extracted verbatim from tool-executor.js constructor
// Body is byte-identical (former L282-L477); deps injected via applyCtorFamily closure
// (u225 deps-destructure convention). Sibling file so inline require("./…") paths unchanged.

// [sync-fix 2026-11-06] u647 carve referenced createAutomationExecutor without
// bringing it — sibling require, same convention as tool-executor.js L694.
const {
  createAutomationExecutor,
} = require("./runtime/automation/automation-executor");

// [beat 2026-11-20] Route the ctor-init degradation trail through the repo-wide
// bounded once-log owner (src/runtime/once-log) so the swallowed error leaves a
// first-occurrence debug trace even before the per-key tally below is read.
const { noteOnce } = require("./runtime/once-log");

// ── [W1110 2026-11-10] Bounded diagnostic sink for ctor-init degradations ───
// _initCore() is a chain of `try { … } catch { this.X = null }` blocks. Every
// one of them is *correct* (init must never throw) but most were also *silent*,
// so a subsystem could be permanently absent for a whole session with zero
// trace. noteInitDegraded() gives one shared, bounded, never-throw outlet:
//   · per-key tally (count / firstReason / lastReason / timestamps)
//   · console.warn at most once per key (no log flood on retry loops)
//   · readable afterwards via getInitDegraded() on the executor
const INIT_DEGRADED_WARN_LIMIT = 8; // distinct keys that may warn

function initDegradedBucket(executor) {
  if (!executor._initDegraded || typeof executor._initDegraded !== "object") {
    executor._initDegraded = Object.create(null);
  }
  return executor._initDegraded;
}

// Reading .message / calling String() can itself throw on a hostile or exotic
// error object (getter traps, revoked proxies). A thrown diagnostic must not
// lose the tally — fall back to a literal reason instead.
function safeInitReason(error) {
  try {
    if (error && typeof error.message === "string" && error.message)
      return error.message;
    const s = String(error === undefined || error === null ? "unknown" : error);
    return s || "unknown";
  } catch (_) {
    return "unknown";
  }
}

function noteInitDegraded(executor, key, error) {
  try {
    // Sanitize FIRST (safeInitReason never throws) — a hostile getter trap on
    // the raw error must not escape into the sink or lose the tally below.
    const reason = safeInitReason(error);
    // Cross-file bounded trace (first occurrence per site, MAX_SITES ceiling)
    // before the tally — the repo-standard once-log owner is the verified sink.
    noteOnce(`tool-executor-ctor-family:${key}`, reason);
    const bucket = initDegradedBucket(executor);
    const now = Date.now();
    const prev = bucket[key];
    if (prev) {
      prev.count += 1;
      prev.lastReason = reason;
      prev.lastAt = now;
      return prev;
    }
    bucket[key] = {
      count: 1,
      firstReason: reason,
      lastReason: reason,
      firstAt: now,
      lastAt: now,
    };
    if (Object.keys(bucket).length <= INIT_DEGRADED_WARN_LIMIT) {
      console.warn(`[tool-executor] init degraded: ${key} — ${reason}`);
    }
    return bucket[key];
  } catch (_) {
    return null; // diagnostics must never throw
  }
}

// Single owner for the ctor-init envelope family — swallowing stays correct
// (init must never throw) but now lands in noteInitDegraded(), never void.
function initSubsystem(executor, key, prop, factory) {
  try {
    executor[prop] = factory();
  } catch (err) {
    noteInitDegraded(executor, key, err);
    executor[prop] = null;
  }
}

// [beat 2026-11-20 07:42 | queue L449 longfn] The 217-line _initCore body was
// lifted VERBATIM into the 8 single-owner init helpers below (this->self, deps
// passed through per the #4175/#4177 module-level-lift convention). Sequence,
// guards, comments and behaviour are byte-identical; applyCtorFamily is now
// wiring-only. Never re-inline these bodies — the row exists because the carve
// (u647) left one giant function.

function _initExecutorState(self, options) {
  self.loadConfig = options.loadConfig;
  self.config = options.config || null; // In-memory decrypted config from relay (has usable API keys)
  self.dataDir = options.dataDir || "";
  self.mainWindow = options.mainWindow || null;
  self.devMode = options.devMode === true; // HQ builds only — enables source writes on YOY source
  self.developerMode = options.developerMode === true; // Standard users — enables coding tools on THEIR OWN projects
  self.projectRoot = options.projectRoot || null; // Repo root for devMode source access
  self.approvalCallback = options.approvalCallback || null; // fn(toolName, args) => Promise<bool>
  self.browserAgentConfirmCallback =
    options.browserAgentConfirmCallback || null; // fn({ requestId, summary, action, details }) => Promise<bool>
  self.browserAgentCaptchaCallback =
    options.browserAgentCaptchaCallback || null; // fn({ requestId, captchaType, url, message }) => Promise<bool>
  self.browserAgentGetProfile = options.browserAgentGetProfile || null; // fn() => Promise<object> — returns saved profile
  self.browserAgentGetMonitors = options.browserAgentGetMonitors || null; // fn() => Promise<array>
  self.browserAgentSaveMonitors = options.browserAgentSaveMonitors || null; // fn(monitors) => Promise<void>
  self.browserAgentLiveCardCallback = options.browserAgentLiveCardCallback || null; // fn(channel, payload) => void — chatroom live card
  self.onFileSaved = null; // async (filePath, fileName, buffer) => void — wired by relay.js to push files to phone + desktop
  self.auditLog = []; // Security audit log (in-memory + file)
  self.isProactiveTurn = false;
  // Entitlements (Free/Pro deep-task quota). Lazily constructed on first use.
  self.entitlementsEnabled =
    options.entitlements !== false &&
    process.env.YOY_ENTITLEMENTS_DISABLED !== "1";
  self.accountManager = options.accountManager || null;
  self._entitlementGate = undefined; // undefined = not yet built, null = unavailable
  self._currentTaskKey = null;
  self._activePids = new Set(); // Tracks active child process PIDs for abort
  self._abortSignal = null; // AbortSignal from agent — set via setAbortSignal() // set true by background/proactive runners before tool calls — triggers privacy hard-gate
  self._abortSignalOwner = null; // [P3-180] run token the slot currently belongs to — see getAbortSignal(owner)
}

function _initExecutorGuards(self, { DesktopSafetyManager, ActionVerifier }) {
  initSubsystem(
    self,
    "access-guard",
    "_accessGuard",
    () => new (require("./runtime/sdk/security/DesktopAccessGuard"))(),
  );
  // Desktop Safety Manager — pause/override/fight detection
  initSubsystem(self, "safety-manager", "_safetyManager", () =>
    DesktopSafetyManager
      ? new DesktopSafetyManager({ mainWindow: self.mainWindow })
      : null,
  );
  // Action Verifier — pre/post action screenshot comparison
  initSubsystem(self, "action-verifier", "_actionVerifier", () =>
    ActionVerifier
      ? new ActionVerifier({
          takeScreenshot: () => self._takeScreenshot(),
          safetyManager: self._safetyManager,
        })
      : null,
  );
}

function _initExecutorStallSentinel(self) {
  // [C77 P3] Stall Sentinel — 45s heartbeat on desktop-automation calls
  // (spec pc-automation-fusion.md P3). Observational only: a silent call
  // trips ONE auto screenshot + user report on the live yoy-learning-event
  // channel. Never aborts — the audited Stop chain owns killing.
  initSubsystem(self, "stall-sentinel", "_stallSentinel", () =>
    require("./tools/stall-sentinel").sharedStallSentinel({
      takeScreenshot: () => self._takeScreenshot(),
      notify: (payload) => {
        const win = self.mainWindow;
        if (
          win &&
          typeof win.isDestroyed === "function" &&
          !win.isDestroyed() &&
          win.webContents
        ) {
          win.webContents.send("yoy-learning-event", payload);
        }
      },
    }),
  );
}

function _initExecutorAutomation(self) {
  // [W6] Automation ladder — built on first automation dispatch
  initSubsystem(
    self,
    "automation-executor",
    "_automationExecutor",
    () => createAutomationExecutor(self) || null,
  );
  // [W7] Publish the ladder so app-control's use_app actions get the same
  // verification + failure-pattern learning + recipe read-back as a11y_click.
  // Best-effort; app-control degrades to its direct path when absent.
  try {
    require("./app-control/ladder-bridge").setLadder(self._automationExecutor);
  } catch (err) {
    noteInitDegraded(self, "ladder-bridge", err);
  }
}

function _initExecutorA11y(self, { A11yBridge }) {
  // A11y Bridge — macOS Accessibility Tree for hybrid element targeting
  initSubsystem(self, "a11y-bridge", "_a11yBridge", () =>
    A11yBridge ? new A11yBridge() : null,
  );
  // ── [P28-u002 2026-11-07] Warm the a11y worker during boot idle ────────
  // Cold a11y snapshot measured 1082ms vs 225ms warm on this machine. The
  // worker is spawned lazily on first use, so this defers ~2.5s past window
  // creation (UI is responsive first) and pays the spawn cost before the
  // user's first automation action. Never blocks construction, never throws.
  try {
    if (self._a11yBridge && typeof self._a11yBridge.prewarm === "function") {
      const __bridge = self._a11yBridge;
      const __warm = () => {
        try {
          const p = __bridge.prewarm();
          if (p && typeof p.catch === "function") {
            p.catch((err) => noteInitDegraded(self, "a11y-prewarm-async", err));
          }
        } catch (err) {
          noteInitDegraded(self, "a11y-prewarm", err);
        }
        try {
          __bridge.startKeepAlive();
        } catch (err) {
          noteInitDegraded(self, "a11y-keepalive", err);
        }
      };
      if (typeof setTimeout === "function") {
        const __t = setTimeout(__warm, 2500);
        if (__t && typeof __t.unref === "function") __t.unref();
      } else {
        __warm();
      }
    }
  } catch (_) {
    /* non-fatal — automation still works, just cold on first call */
  }
}

function _initExecutorVision(self, { VisionClient }) {
  // Vision Client — Multi-provider visual grounding via SpecialistRouter
  try {
    if (VisionClient) {
      const { VisionClient: VC } = require("./tools/vision-client");
      self._visionClient = new VC({ logger: console });
      // Single owner: the no-apiKey and router-throw paths carried self exact
      // body twice. It is declared OUTSIDE the try below on purpose: the catch
      // of that same try also calls it, and a const declared inside a try is
      // not visible in its own catch. It sat inside until 2026-11-17, so the
      // fallback threw ReferenceError and the outer catch discarded the vision
      // client instead of degrading it to the legacy provider.
      const applyLegacyProvider = () => {
        const { detectVisionProvider } = require("./tools/vision-client");
        const cfg = self.loadConfig();
        const vp = detectVisionProvider(cfg.apiKeys || [], cfg.provider || "");
        if (vp) self._visionClient.setProvider(vp);
      };
      // ── Wave 2: Use SpecialistRouter for chat-provider-first vision routing ──
      try {
        const specialistRouter = require("./ai/specialist-router");
        const config = self.loadConfig();
        const visionResult = specialistRouter.resolve("vision", {
          currentProvider: config.provider || "",
          apiKeys: config.apiKeys || [],
        });
        if (visionResult?.apiKey) {
          // BUGFIX: setProvider() reads .provider (not .name) — the old {name:...}
          // call left the client on its constructor default (openai/gpt-4o-mini)
          // even when SpecialistRouter chose zai/google/anthropic. Also pass
          // baseUrl so the client hits the right endpoint for ANY provider.
          const _vp = visionResult.provider;
          let _vBaseUrl = "https://api.openai.com/v1";
          if (_vp === "zai" || _vp === "zhipu" || _vp === "z.ai") {
            _vBaseUrl = "https://api.z.ai/api/paas/v4";
          } else if (_vp === "google") {
            _vBaseUrl = "https://generativelanguage.googleapis.com/v1beta";
          } else if (_vp === "anthropic") {
            _vBaseUrl = "https://api.anthropic.com/v1";
          }
          self._visionClient.setProvider({
            provider: _vp,
            key: visionResult.apiKey,
            model: visionResult.model,
            baseUrl: _vBaseUrl,
          });
          self._visionProvider = visionResult;
        } else {
          applyLegacyProvider();
        }
      } catch (_srErr) {
        // Fallback to old detectVisionProvider — but record WHY the router
        // path failed: silently degrading to a worse provider was invisible.
        noteInitDegraded(self, "vision-specialist-router", _srErr);
        applyLegacyProvider();
      }
    } else {
      self._visionClient = null;
    }
  } catch (_e) {
    noteInitDegraded(self, "vision-client-init", _e);
    self._visionClient = null; // non-fatal
  }
}

function _initExecutorPerception(
  self,
  { PerceptionRouter, createTelemetryLogger },
) {
  // Perception Router — unified screen understanding (a11y + vision)
  initSubsystem(self, "perception-router", "_perceptionRouter", () =>
    PerceptionRouter
      ? new PerceptionRouter({
          a11yBridge: self._a11yBridge,
          takeScreenshot: () => self._takeScreenshot(),
          visionClient: self._visionClient,
          logger: console,
        })
      : null,
  );
  self.telemetry = createTelemetryLogger({
    dataDir: self.dataDir,
    releaseVersion: require("./runtime/build-info").releaseTag(),
    qaMode:
      process.argv.includes("--qa-mode") || process.env.YOY_QA_MODE === "1",
  });
}

function _initExecutorNut(self, { nut }) {
  // Try loading nut.js at construction
  nut.loadNutJs();
  // [W3P4 FIX] Bind __nut for desktop mixin — live getters so values
  // resolve after async nut.js load completes (was undefined since phase 2)
  self.__nut = {
    get load() {
      return nut.loadNutJs;
    },
    get key() {
      return nut.nutKey;
    },
    get mouse() {
      return nut.nutMouse;
    },
    get keyboard() {
      return nut.nutKeyboard;
    },
    get screen() {
      return nut.nutScreen;
    },
    get straightTo() {
      return nut.nutStraightTo;
    },
    get point() {
      return nut.nutPoint;
    },
    get button() {
      return nut.nutButton;
    },
    get keyObj() {
      return nut.nutKey;
    },
    get resolveKey() {
      return nut.getNutKey;
    },
    get isLoaded() {
      return nut.nutLoaded;
    },
  };
}

function applyCtorFamily(ToolExecutor, deps) {
  ToolExecutor.prototype._initCore = function _initCore(options = {}) {
    _initExecutorState(this, options);
    _initExecutorGuards(this, deps);
    _initExecutorStallSentinel(this);
    _initExecutorAutomation(this);
    _initExecutorA11y(this, deps);
    _initExecutorVision(this, deps);
    _initExecutorPerception(this, deps);
    _initExecutorNut(this, deps);
  };

  // [W1110] Read the bounded ctor-init degradation tally (observability + tests).
  // Returns a copy so callers cannot mutate live state.
  ToolExecutor.prototype.getInitDegraded = function getInitDegraded() {
    try {
      const bucket = this._initDegraded;
      if (!bucket || typeof bucket !== "object") return {};
      const out = {};
      for (const key of Object.keys(bucket))
        out[key] = Object.assign({}, bucket[key]);
      return out;
    } catch (_) {
      return {}; // diagnostics read must never throw
    }
  };

  // [W1110] Test/repair hook — clear the tally without rebuilding the executor.
  ToolExecutor.prototype.resetInitDegraded = function resetInitDegraded() {
    this._initDegraded = Object.create(null);
    return this;
  };
}

module.exports = {
  applyCtorFamily,
  noteInitDegraded,
  INIT_DEGRADED_WARN_LIMIT,
};
