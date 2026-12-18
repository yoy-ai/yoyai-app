// relay-core-wiring.js — [AME C88] init() tail wiring band,
// extracted byte-verbatim from relay.js init() L626-869 @ de1ef878 (244L/12,486B).
// Eight sequential bands:
//   1. AI Engine v1.0 ctor (Universal Failover callbacks + API region)
//   2. Topics System (await _initTopics)
//   3. Continuity Engine (crash detection + 7-day recovery, await)
//   4. Startup orphaned-message truncation
//   5. TokenBudgetManager ctor + load (await)
//   6. Nerve System wiring
//   7. Env OpenAI-key injection into YAR
//   8. DCI-corpus history restore + workspace-watcher rebind
// Factory form (C86/C87 lineage — FIRST ASYNC FACTORY: band carries awaits):
//   await wireCoreWiring.call(this, config, dataDir, _resolveRelayConfig)
// Captures two init() locals as explicit params (config, dataDir) + one
// module-level helper (_resolveRelayConfig) passed by reference.
// TokenBudgetManager require MOVED here from relay.js head L48 (this part
// became its only consumer). All requires resolve identically from
// src/chatroom/ (C86 G6 doctrine).
//
// [debt row 5.0 cc61 — 2026-11-18 beat] wireCoreWiring carried all eight bands
// inline = Cognitive Complexity 61 vs 30 allowed (eslint :37 warning). Bands
// 1/4/6/7/8 + watcher-rebind split verbatim into single-owner helpers below
// (.call(this) keeps the relay binding identical to the inline form); bands
// 2/3/5 stay in the shell because they own the factory's exactly-3 awaits
// (r90 G8 pin). Only mechanical moves: no branch added/removed/reordered, no
// threshold raised, no eslint-disable. Band 8 split into orchestrator +
// per-channel walker; _corpusTimestamp hoisted out of the per-line loop
// (pure function, closes over nothing) — same class as #3700/#3639/#3636.
const TokenBudgetManager = require("../billing/token-budget-manager");
const logger = require("../runtime/logger");
const path = require("path");
const { getPath } = require("../runtime/paths");
const { _resolvePrimaryProvider } = require("./relay-config-helpers");
const boundary = require("../runtime/util/boundary-fs");

// DEBT single owner: the ONE place intentionally-silenced best-effort errors in this
// band are recorded. Replaces 4 hand-copied comment-only catch bodies. Bounded twice
// (200-char message) and pure-recording: a failing optional side-effect must never
// escalate a recoverable failure, and the trail must not grow without limit.
const _swallowed = { count: 0, last: "" };
function noteSwallowed(site, e) {
  _swallowed.count++;
  _swallowed.last = String(site + ": " + ((e && e.message) || e || "")).slice(0, 200);
  return _swallowed.last;
}

// [debt row 5.0 cc61] Band 1 — AI Engine v1.0 ctor, Universal Failover
// callbacks and API-region injection (verbatim; owner of the failover badge
// suppression + transparency-emit sentinels).
function _wireAiEngineBand(dataDir, _resolveRelayConfig) {
  // Initialize AI Engine v1.0 (with Universal Failover)
  try {
    const { AIEngine } = require("../ai/engine");
    this.aiEngine = new AIEngine({
      dataDir: dataDir,
      toolExecutor: this.toolExecutor,
      securityConfig: this._loadSecurityConfig(),
      onToolCall: (toolName, args) => {
        logger.debug(`[Engine] 🔧 Tool call: ${toolName}`);
        // Notify desktop UI about tool execution
        this._notifyDesktop("tool-call", { tool: toolName, args });
      },
      onToolResult: (toolName, result, ms) => {
        logger.debug(`[Engine] ✅ Tool result: ${toolName} (${ms}ms)`);
        this._notifyDesktop("tool-result", { tool: toolName, result, durationMs: ms });
      },
      onFailover: (from, to, error) => {
        logger.debug(`[Engine] ⚡ Failover: ${from} → ${to} (${error})`);
        // Fixed (fallback-badge incident): suppression lives in relay-config-helpers (single owner).
        const _engPrimary = _resolvePrimaryProvider(this);
        const _toProv = String(to || "").toLowerCase();
        const _isEngPrimary = !!(_engPrimary && _toProv === String(_engPrimary).toLowerCase());
        if (_isEngPrimary) {
          logger.debug(`[Engine] Failover target is user's primary (${_engPrimary}) — suppressing badge`);
        } else {
          this._notifyDesktop("failover", { from, to, error });
          try {
            this._emitTransparency("failover", `Failover: ${from} → ${to}`);
          } catch (_e) {
            noteSwallowed(
              "failover.transparencyEmit",
              _e,
            ); /* best-effort optional transparency emit — desktop toast already notified; safe to ignore */
          }
        }
      },
      onFailoverHint: (fromLabel, toLabel) => {
        // Real-time notification: fires the moment cascade starts, before retry completes
        logger.debug(`[Engine] ⚡ Failover hint: ${fromLabel} → ${toLabel}`);
        this._notifyDesktop("failover", { from: fromLabel, to: toLabel, error: "switching" });
        try {
          this._emitTransparency("failover", `Switching: ${fromLabel} → ${toLabel}...`);
        } catch (_e) {
          noteSwallowed(
            "failover.transparencyHint",
            _e,
          ); /* best-effort optional transparency hint emit — desktop toast already notified; safe to ignore */
        }
      },
      onProviderInfo: (provider, model) => {
        this._notifyDesktop("provider-info", { provider, model });
      },
    });
    logger.debug("[Chatroom] ✅ AI Engine v1.0 initialized (Universal Failover active)");
    // Set API region from user config (international or china)
    try {
      const { setApiRegion } = require("../ai/engine");
      const _regionCfg = _resolveRelayConfig(this);
      const _region = _regionCfg.apiRegion || _regionCfg.region || "international";
      setApiRegion(_region);
      logger.debug(`[Chatroom] API region set to: ${_region}`);
    } catch (_re) {
      logger.debug("[Chatroom] Could not set API region:", _re.message);
    }
  } catch (e) {
    logger.debug("[Chatroom] AI Engine not available, using legacy mode:", e.message);
    this.aiEngine = null;
  }
}

// [debt row 5.0 cc61] Band 4 — startup orphaned-message truncation (verbatim).
function _truncateOrphanedStartupMessage() {
  // ── Startup: abort any in-progress task from previous session ─────────────
  // If the last history entry is a user message with no AI reply following it,
  // it means the app was killed mid-task. Prevent it from re-running by setting
  // a flag. The orphaned message would re-trigger a full task run on next startup.
  if (this.history.length > 0) {
    const lastEntry = this.history[this.history.length - 1];
    if (lastEntry && (lastEntry.role === "user" || lastEntry.sender === "user")) {
      // Truncate the orphaned user message so it won't re-trigger
      this.history.pop();
      logger.debug("[Chatroom] Startup: removed orphaned in-progress user message to prevent timeout loop");
    }
  }
  // ─────────────────────────────────────────────────────────────────────────
}

// [debt row 5.0 cc61] Band 6 — Nerve System wiring (verbatim).
function _wireNerveSystemBand() {
  // ── Nerve System — Wire health monitoring into all subsystems ──────
  try {
    const { nerveBus } = require("./nerve-bus");
    const { wireNerveEndpoints } = require("./nerve-endpoints");
    this.nerveBus = nerveBus;
    nerveBus.setPersistencePath(this.dataDir || undefined);
    wireNerveEndpoints(this);
    logger.debug("[Chatroom] ✅ Nerve System wired — self-healing active");
  } catch (e) {
    logger.debug("[Chatroom] Nerve System not available (non-fatal):", e.message);
  }
}

// [debt row 5.0 cc61] Band 7 — env OpenAI-key injection (verbatim).
function _injectEnvOpenAiKey() {
  // Inject decrypted OpenAI key into AI Router (for benchmark instance)
  try {
    const envKey = process.env.YOY_OPENAI_KEY;
    if (envKey) {
      if (typeof this.memorySystem.setApiKey === "function") this.memorySystem.setApiKey(envKey);
      logger.debug(`[Chatroom] ✅ OpenAI key injected into Memory System (len=${envKey.length})`);
      // Also overwrite config.apiKeys so YAR providers get the decrypted key
      if (this.config?.apiKeys && Array.isArray(this.config.apiKeys)) {
        for (const k of this.config.apiKeys) {
          // FIX: Only overwrite OpenAI provider keys — never touch zai-coding/zai/zhipu
          // z.ai keys are completely separate from OpenAI keys
          if (k.provider === "openai") {
            k.key = envKey;
          }
        }
        logger.debug("[Chatroom] ✅ Config apiKeys overwritten with decrypted key");
      }
    }
  } catch (e) {
    console.warn("[Chatroom] Key injection failed:", e?.message || e);
  }
}

// [debt row 5.0 cc61] Band 8 (per-entry) — corpus timestamp normaliser,
// hoisted out of the per-line loop (pure function, closes over nothing).
// v1.6.1: normalize corpus timestamps (ISO strings) to epoch ms —
// mixed formats break renderer sorting & duplicate live entries.
// [P0 2026-11-01] Return null — NOT Date.now() — when a timestamp is
// missing or unparseable. The old Date.now() fallback stamped stale
// entries as "just now", silently defeating the age gate and letting
// months-old messages replay as fresh on every boot.
function _corpusTimestamp(raw) {
  if (typeof raw === "number" && raw > 0) return raw;
  if (typeof raw === "string" && raw) {
    const p = Date.parse(raw);
    if (!Number.isNaN(p)) return p;
  }
  return null;
}

// [debt row 5.0 cc61] Band 8 (per-channel) — read one DCI corpus channel and
// push age-gated, restored-marked entries into relay.history (verbatim loop
// body; returns kept-line count for the orchestrator's total).
function _restoreCorpusChannel(_ch, _corpusDir, _cutoff, _RESTORED_PREFIX, _maxRestore) {
  const _corpusFile = path.join(_corpusDir, `${_ch}.jsonl`);
  if (!boundary.exists(_corpusFile)) return 0;
  const _lines = boundary.read(_corpusFile, "utf8").trim().split("\n").filter(Boolean);
  const _recent = _lines.slice(-_maxRestore);
  let _channelRestored = 0;
  let _kept = 0;
  for (const _line of _recent) {
    try {
      const _entry = JSON.parse(_line);
      const _ts = _corpusTimestamp(_entry.timestamp);
      if (_ts === null) continue; // undated entry — refuse to restore
      if (_cutoff && _ts < _cutoff) continue; // (1) too old to restore
      if (_entry.user) {
        const _text = String(_entry.user);
        this.history.push({
          role: "user",
          // (3) only prefix when not already prefixed (idempotent across double restores)
          text: _text.startsWith("[restored-history") ? _text : _RESTORED_PREFIX + _text,
          source: _ch,
          timestamp: _ts,
          restored: true, // (2)
        });
        _channelRestored++;
      }
      if (_entry.assistant) {
        this.history.push({
          role: "assistant",
          text: String(_entry.assistant),
          source: _ch,
          timestamp: _ts,
          restored: true,
        });
        _channelRestored++;
      }
      _kept++;
    } catch (_) {
      noteSwallowed(
        "historyRestore.perLine",
        _,
      ); /* best-effort optional restore — skip malformed corpus line; safe to ignore */
    }
  }
  if (_channelRestored === 0 && _lines.length > 0 && _cutoff) {
    console.log(
      `[Chatroom] HISTORY RESTORE: ${_ch} — all ${_lines.slice(-_maxRestore).length} recent entries older than cutoff, skipped`,
    );
  }
  return _kept;
}

// [debt row 5.0 cc61] Band 8 (orchestrator) — opt-in gate + age cutoff +
// directive-neutralising prefix, walks the channels (verbatim gate logic).
function _restoreDciCorpusHistory() {
  console.log("[Chatroom] HISTORY RESTORE: starting...");
  // ── Restore recent conversation history from DCI corpus ────────────────
  // On restart, this.history[] is empty. Load the last N conversations from
  // the DCI corpus (desktop.jsonl + telegram.jsonl) so the LLM has immediate
  // context for follow-up messages like "yes please" or "go ahead".
  try {
    const _dataDir = this.dataDir || ".";
    const _corpusDir = getPath("dciCorpus", _dataDir);
    // [W50-FIX 2026-10-18] Benchmark/eval isolation: HISTORY RESTORE re-feeds the
    // previous run's Q&A into this.history on boot. GAIA reruns use the SAME 20
    // tasks, so the agent "recognised" tasks and answered from stale memory in 0s
    // ("duplicate noted (sent twice)", "verified earlier this session"). Env gate
    // lets eval instances boot with a truly clean history.
    // [P0 2026-11-01 — BOSS DIRECTIVE: RESTORE IS NOW OPT-IN]
    // Boss: 「我冇畀呢個 history…我唔要呢兩樣嘢再發生」
    // The restore re-injected the last 8 DCI-corpus turns (desktop + telegram)
    // into this.history on EVERY boot, and the renderer painted them into the
    // chatroom. Because telegram.jsonl was still being written, each restart
    // replayed yesterday's Telegram directives ("remove that stop order",
    // "stop existing AME") as if they were fresh. Default is now OFF — a human
    // must explicitly set YOY_HISTORY_RESTORE=1 to re-enable.
    const _userOptIn = process.env.YOY_HISTORY_RESTORE === "1";
    const _noRestore =
      !_userOptIn || process.env.YOY_NO_HISTORY_RESTORE === "1" || process.env.YOY_BENCHMARK_MODE === "1";
    const _channels = _noRestore ? [] : ["desktop", "telegram"];
    if (_noRestore) {
      console.log("[Chatroom] HISTORY RESTORE: disabled (opt-in only — set YOY_HISTORY_RESTORE=1 to enable)");
    }
    let _restored = 0;
    const _maxRestore = 8; // last 8 turns per channel
    // [P0 2026-11-01 — HISTORY RESTORE REPLAY] Root cause of the fleet-wide
    // restart loop: restored entries had NO age limit and NO historical
    // marking, so every restart re-fed yesterday's directive messages
    // ("please remove that stop order", "give the Shopify work to Grace")
    // back into this.history — and AME/autoloop agents ACTED on them again.
    // Three defences:
    //   (1) age gate — only entries newer than YOY_RESTORE_MAX_AGE_HOURS (12h)
    //   (2) restored:true marker — downstream + renderer can see provenance
    //   (3) directive-neutralising prefix on restored USER texts so the LLM
    //       treats them as history, not fresh instructions to execute.
    const _maxAgeMs = (() => {
      const h = Number(process.env.YOY_RESTORE_MAX_AGE_HOURS);
      return (Number.isFinite(h) && h >= 0 ? h : 12) * 3600 * 1000;
    })();
    const _cutoff = _maxAgeMs > 0 ? Date.now() - _maxAgeMs : 0;
    const _RESTORED_PREFIX = "[restored-history — 只供上下文，唔好再執行或回覆] ";
    for (const _ch of _channels) {
      _restored += _restoreCorpusChannel.call(this, _ch, _corpusDir, _cutoff, _RESTORED_PREFIX, _maxRestore);
    }
    if (_restored > 0) {
      console.log(
        `[Chatroom] ✅ Restored ${_restored} recent conversations from DCI corpus into history (age-gated ≤${Math.round(_maxAgeMs / 3600000)}h, marked restored)`,
      );
    }
  } catch (_e) {
    console.log("[Chatroom] History restore from DCI corpus failed (non-fatal):", _e.message);
  }
}

// [debt row 5.0 cc61] Watcher rebind (verbatim).
function _rebindWorkspaceWatcher() {
  // [COMPAT FIX 2026-09-19] Watcher started in constructor with dataDir=undefined
  // (this.dataDir assigns later, in init()) — it fell back to the shared
  // standalone path. Now dataDir is correct: rebind to per-instance zones.
  try {
    if (this._workspaceWatcher) {
      this._workspaceWatcher.stop();
      this._workspaceWatcher._dataDir = this.dataDir;
      this._workspaceWatcher.start();
      logger.debug("[Relay] workspace watcher rebound to per-instance dataDir:", this.dataDir);
    }
  } catch (_we) {
    logger.debug("[Relay] workspace watcher rebind error:", _we.message);
  }
}

async function wireCoreWiring(config, dataDir, _resolveRelayConfig) {
  // Band 1: AI Engine v1.0 ctor (Universal Failover callbacks + API region)
  _wireAiEngineBand.call(this, dataDir, _resolveRelayConfig);

  // Band 2: Topics System — Initialize topic manager
  await this._initTopics();

  // ── Band 3: Continuity Engine: Crash Detection + 7-Day Recovery ────────────
  // If .clean-exit flag is missing → YOY crashed. Scan last 7 days of chat
  // history, summarize into ~2000 token briefing, write to WARRIOR_WAKEUP.md.
  // The existing read path in context.js already injects it into system prompt.
  try {
    const cleanExitPath = path.join(this.dataDir || ".", ".clean-exit");
    const crashDetected = !boundary.exists(cleanExitPath);

    if (crashDetected) {
      logger.debug("[Continuity] ⚠️ No clean-exit flag — crash detected. Running 7-day recovery...");
      await this._saveContextSnapshot({ scanHistory: true, reason: "crash-recovery" });
    } else {
      // Clean exit — remove the flag so next crash is detectable
      try {
        boundary.remove(cleanExitPath);
      } catch (_) {
        noteSwallowed(
          "continuity.clearCleanExitFlag",
          _,
        ); /* cleanup — flag may not exist on first run; safe to ignore */
      }
      logger.debug("[Continuity] Clean exit confirmed — flag cleared");
    }
  } catch (_e) {
    logger.warn("[Continuity] crash-recovery check failed (non-fatal):", _e?.message || _e);
  }
  // ─────────────────────────────────────────────────────────────────────────

  // Band 4: Startup orphaned in-progress task truncation
  _truncateOrphanedStartupMessage.call(this);

  // Band 5: v1.5.161: Initialize Token Budget Manager (Wave 10)
  // Manages per-user token budgets for Pro tier
  // v1.5.214: Also check accountTier — agent.js defaults to "power_user"
  // while relay defaulted to "free" (inconsistent billing tiers).
  // [C773] No literal fallback: explicit tier passes through; absent tier
  // resolves inside TBM (BYO-key self-detection, converging for all instances).
  const tier = config?.tier || config?.accountTier;
  this.tokenBudgetManager = new TokenBudgetManager({
    dataDir: this.dataDir,
    tier: tier,
    apiKeys: config?.apiKeys,
    monthlyBudget: null, // Will be set based on tier
  });
  await this.tokenBudgetManager.load();
  logger.debug(`[Budget] TokenBudgetManager initialized: ${tier} tier`);

  // Band 6: Nerve System — Wire health monitoring into all subsystems
  _wireNerveSystemBand.call(this);

  // Band 7: Env OpenAI-key injection into YAR
  _injectEnvOpenAiKey.call(this);

  // Band 8: Restore recent conversation history from DCI corpus
  _restoreDciCorpusHistory.call(this);

  logger.debug("[Chatroom] Relay initialized (shared-runtime mode)");

  _rebindWorkspaceWatcher.call(this);
}

module.exports = { wireCoreWiring };
