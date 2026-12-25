/**
 * TokenBudgetManager
 *
 * Manages per-user API token budgets for YOY Pro.
 * YOY holds master API keys and resells AI access under subscription.
 * ROAL + context efficiency means actual usage is 5-10x lower than raw API usage.
 */

const fs = require("fs").promises;
const path = require("path");
const logger = require("../runtime/logger.js");
const { getPath } = require("../runtime/paths"); // canonical path map
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write"); // [C772] truncation-safe save

class TokenBudgetManager {
  constructor(config) {
    this.dataDir = config.dataDir || "./user_memories";
    // [C773 2026-11-12] Tier resolution split-brain root cause: relay defaulted
    // "free", agent.js defaulted "power_user", and the PERSISTED usage.json tier
    // (written at cycle creation) was never reconciled with runtime config. A
    // machine with 6 BYO keys but no explicit tier stayed gated as "free"/500K
    // while its real burn was 11.3M — the 2026-11-12 triple budget-block.
    // Resolution order: explicit config tier > BYO-key detection (config.json in
    // dataDir, self-read so BOTH TBM instances converge) > defer to persisted.
    this.tierExplicit = !!(config.tier || config.accountTier);
    this.tier = config.tier || config.accountTier || null; // null = resolve via detection/defer
    this.apiKeys = Array.isArray(config.apiKeys) ? config.apiKeys : null;
    this.usageFile = path.join(getPath("billing", this.dataDir), "usage.json");
    this.usageData = null;

    // Default tier allocations — MUST be defined before getBudgetByTier() is called
    this.tierBudgets = {
      free: 0,
      pro_basic: 500000,
      pro_premium: 2000000,
      power_user: Infinity,
      unlimited: Infinity, // [C771b] alias of power_user — HugoDay config tier
    };

    this.monthlyBudget = config.monthlyBudget || this.getBudgetByTier(this.tier);
  }

  /**
   * Get monthly budget for a given tier
   */
  getBudgetByTier(tier) {
    if (this.tierBudgets[tier] !== undefined) return this.tierBudgets[tier];
    // [C771b] unlimited-class aliases must NOT fall into the 500K pro_basic fallback
    if (tier === "unlimited" || tier === "power_user") return Infinity;
    // [FIX 2026-12-21] null/undefined = DEFERRED resolution (see constructor:
    // "null = resolve via detection/defer"), NOT an unknown tier. The constructor
    // calls getBudgetByTier(this.tier) before load()/initUsageData() can resolve
    // BYO-key detection, which spammed `unknown tier "null"` on every init
    // (582/day in keep-alive.out) and pre-locked pro_basic 500K. Stay silent here;
    // the caller reconciles via load() -> _reconcileTier()/initUsageData().
    if (tier == null) return this.tierBudgets.pro_basic;
    logger.warn(`[Budget] unknown tier "${tier}" — falling back to pro_basic budget`);
    return this.tierBudgets.pro_basic;
  }

  /**
   * Load usage data from disk
   *
   * [W50 2026-10-18] Previously ANY error here was treated as "file doesn't
   * exist" and fell through to initUsageData() + save(), which OVERWROTE the
   * stored usage file. One corrupt JSON byte, or a transient EACCES/EBUSY,
   * silently reset the user's spending counters to a fresh budget — destroying
   * the source of truth for money. Only ENOENT may mean "new user". Every other
   * failure now preserves the bytes (quarantine copy) and records `loadFailed`
   * so callers can surface it instead of pretending the account is clean.
   */
  async load() {
    let raw = null;
    try {
      raw = await fs.readFile(this.usageFile, "utf-8");
    } catch (error) {
      if (error && error.code === "ENOENT") {
        // Genuinely a first run — safe to create.
        this.usageData = this.initUsageData();
        await this.save();
        return this;
      }
      // Read failed for a non-ENOENT reason (EACCES / EISDIR / EBUSY / IO).
      // Do NOT write over whatever is on disk.
      this.loadFailed = true;
      this.loadError = error && error.message ? error.message : String(error);
      logger.error(`[Budget] Could not read usage file (${error && error.code}): ${this.loadError}`);
      this.usageData = this.initUsageData();
      return this;
    }

    try {
      this.usageData = JSON.parse(raw);
      // [C773] -1 sentinel => Infinity (JSON cannot serialize Infinity).
      if (this.usageData.monthlyBudget === -1) this.usageData.monthlyBudget = Infinity;
      await this.checkCycleReset();
      await this._reconcileTier();
      await this._normaliseStalePowerUserBudget();
    } catch (error) {
      // Readable bytes but corrupt content (bad JSON / bad shape).
      // Preserve the bytes for recovery instead of clobbering them.
      this.loadFailed = true;
      this.loadError = `corrupt usage file: ${error && error.message ? error.message : String(error)}`;
      const quarantine = `${this.usageFile}.corrupt-${Date.now()}`;
      try {
        await fs.writeFile(quarantine, raw, "utf-8");
        logger.error(`[Budget] Corrupt usage file quarantined to ${quarantine}`);
      } catch (copyErr) {
        logger.error(`[Budget] Corrupt usage file could not be quarantined: ${copyErr.message}`);
      }
      this.usageData = this.initUsageData();
      return this;
    }

    return this;
  }

  /**
   * Last instant of the month that contains `d`, in LOCAL time.
   * [P3-121 2026-10-31] The cycle boundary used to be `new Date(y, m+1, 0)` —
   * the last day at 00:00 — so on the final day of every month `now > cycleEnd`
   * was already true: the first `load()` of the day archived the whole month and
   * zeroed `used`, and because `resetMonthly()` re-created the same
   * already-expired boundary, EVERY later load reset again. GraceRoy's live file
   * (2026-10-31) shows the residue: cycleStart 2026-09-30T12:48Z with cycleEnd
   * 2026-09-29T14:00Z — a cycle born before it started, archiving `totalUsed: 0`
   * — and `history` grown to 212 entries, one per load on a month-end day.
   * @param {Date} d any date inside the month
   * @returns {Date} that month's last day at 23:59:59.999 local
   */
  _monthEnd(d) {
    return new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
  }

  /**
   * Initialize new usage data structure
   */
  initUsageData() {
    const now = new Date();
    const cycleEnd = this._monthEnd(now); // [P3-121] end of the last day, not its 00:00
    // [C773] A brand-new file must never persist an unresolved (null) tier.
    if (this.tier == null) {
      this.tier = this._detectByoKeyTierSync() ? "power_user" : "free";
      this.monthlyBudget = this.getBudgetByTier(this.tier);
    }

    return {
      tier: this.tier,
      cycleStart: now.toISOString(),
      cycleEnd: cycleEnd.toISOString(),
      monthlyBudget: this.monthlyBudget,
      used: 0,
      byModel: {},
      byRequestType: {
        roar_step: 0,
        direct: 0,
        short_circuit: 0,
        tool_call: 0,
      },
      history: [],
    };
  }

  /**
   * Check if we need to reset for a new billing cycle
   */
  async checkCycleReset() {
    const now = new Date();
    // [P3-121] Compare against the END of the stored end-day, not its 00:00.
    // Files written before this fix hold the last day at 00:00 local, so a raw
    // `now > cycleEnd` reset them a day early on every month-end; the end-of-day
    // projection keeps those files (and any legacy backup) correct without a
    // migration, and is a no-op for the new 23:59:59.999 value.
    const stored = new Date(this.usageData.cycleEnd);
    const cycleEnd = this._monthEnd(stored);

    if (now > cycleEnd) {
      // [P3-121] A file that predates `history` (or was hand-edited) must not
      // turn the reset into a crash inside a background load.
      if (!Array.isArray(this.usageData.history)) this.usageData.history = [];
      // Save to history before reset
      this.usageData.history.push({
        cycleStart: this.usageData.cycleStart,
        cycleEnd: this.usageData.cycleEnd,
        totalUsed: this.usageData.used,
        monthlyBudget: this.usageData.monthlyBudget,
      });

      // Reset for new cycle
      await this.resetMonthly();
    }
  }

  /**
   * Save usage data to disk
   */
  async save() {
    const billingDir = path.dirname(this.usageFile);
    await fs.mkdir(billingDir, { recursive: true });
    // [C772 2026-11-08] Atomic save (W50 continuity — usage.json IS money).
    // Plain fs.writeFile truncates the target BEFORE writing; a concurrent
    // reader (the other live Electron instance) could read 0/half bytes and
    // W50's corrupt-file path would quarantine the counter file. task-store
    // got writeJsonAtomicSync on 2026-10-17 for the same failure class —
    // usage.json was simply missed. rename(2) is atomic on POSIX + Windows.
    writeJsonAtomicSync(this.usageFile, this.usageData, 2);
  }

  // ── [C772] Cross-process claim mutex ─────────────────────────────
  // Two Electron instances (remote-debugging 9242/9262) both read-modify-
  // write usage.json => classic lost-update on the money counters. This
  // lockfile CAS serialises load -> mutate -> save across processes.
  // NON-BLOCKING by design: try-claim + bounded spin (~1.5s worst case)
  // + legacy fallback, so the money-recording path can never be stalled
  // or broken by the fence (same posture as scheduler claim-fence.js).
  // Read-only callers (getRemainingBudget etc.) stay lock-free.
  static get USAGE_CLAIM_TTL_MS() {
    return 15000;
  }

  // ── [C772] claim-fence helpers (single-owner extraction 2026-11-16) ──
  // Each helper owns one fence concern; _withUsageClaim is flow-only.
  async _ensureClaimDir(lockPath) {
    await fs.mkdir(path.dirname(lockPath), { recursive: true }).catch((e) => {
      if (global.YOY_DEBUG) console.debug("[Budget] claim dir mkdir:", e && e.message);
    });
  }

  async _clearStaleClaim(lockPath, ttl) {
    try {
      const st = await fs.stat(lockPath);
      if (Date.now() - st.mtimeMs > ttl) {
        await fs.unlink(lockPath).catch((e) => {
          if (global.YOY_DEBUG) console.debug("[Budget] stale-unlink:", e && e.message);
        });
      }
    } catch (_st) {
      if (global.YOY_DEBUG) console.debug("[Budget] stale-check:", _st && _st.message); // ENOENT = free to claim
    }
  }

  // Throws EEXIST when a live holder holds the lock (caller backs off).
  async _acquireClaim(lockPath) {
    const fd = await fs.open(lockPath, "wx");
    try {
      await fd.writeFile(String(process.pid));
    } catch (_pw) {
      if (global.YOY_DEBUG) console.debug("[Budget] pid write skipped:", _pw && _pw.message);
    }
    await fd.close();
  }

  async _releaseClaim(lockPath) {
    try {
      await fs.unlink(lockPath);
    } catch (_ru) {
      if (global.YOY_DEBUG) console.debug("[Budget] claim release:", _ru && _ru.message);
    }
  }

  async _withUsageClaim(fn) {
    const lockPath = this.usageFile + ".claim.lock";
    // First-ever record: the billing dir may not exist yet — the claim must
    // not ENOENT-fallback to the unlocked path (that is the lost-update bug).
    await this._ensureClaimDir(lockPath);
    const ttl = TokenBudgetManager.USAGE_CLAIM_TTL_MS;
    for (let attempt = 0; attempt < 6; attempt++) {
      let claimed = false;
      try {
        await this._clearStaleClaim(lockPath, ttl);
        await this._acquireClaim(lockPath);
        claimed = true;
        try {
          return await fn();
        } finally {
          await this._releaseClaim(lockPath);
        }
      } catch (fenceErr) {
        if (!claimed && fenceErr && fenceErr.code === "EEXIST") {
          await new Promise((r) => setTimeout(r, 120 * (attempt + 1))); // backoff-spin, holder holds for ms
          continue;
        }
        logger.warn(
          "[Budget] claim lock failed (" +
            (fenceErr && fenceErr.message ? fenceErr.message : String(fenceErr)) +
            ") — falling back to legacy unlocked write",
        );
        break;
      }
    }
    // Lost claim after spin OR fence failure: legacy path (never lose a record).
    return fn();
  }

  /**
   * Record token usage after each API call
   * @param {number} tokens - Number of tokens used
   * @param {string} model - Model identifier
   * @param {string} requestType - 'roar_step'|'direct'|'short_circuit'|'tool_call'
   */
  /**
   * Record token usage after each API call — [C772] now cross-process safe.
   * @param {number} tokens - Number of tokens used
   * @param {string} model - Model identifier
   * @param {string} requestType - 'roar_step'|'direct'|'short_circuit'|'tool_call'
   */
  async recordUsage(tokens, model, requestType, meta = null) {
    return this._withUsageClaim(() => this._recordUsageLocked(tokens, model, requestType, meta));
  }

  // [R04] one-time migration of the legacy `roal_step` typo bucket
  _migrateLegacyTypoBucket() {
    if (this.usageData.byRequestType && this.usageData.byRequestType.roal_step) {
      this.usageData.byRequestType.roar_step =
        (this.usageData.byRequestType.roar_step || 0) + this.usageData.byRequestType.roal_step;
      delete this.usageData.byRequestType.roal_step;
    }
  }

  // ── Tier 2: per-thread attribution + USD estimate (observability only) ──
  // meta = { threadId, inputTokens, outputTokens } — all optional.
  _recordThreadAttribution(tokens, model, meta) {
    if (!(meta && meta.threadId)) return;
    if (!this.usageData.byThread) this.usageData.byThread = {};
    const t = (this.usageData.byThread[meta.threadId] ||= {
      tokens: 0,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      estCostUsd: 0,
      models: {},
      firstSeen: Date.now(),
      lastSeen: Date.now(),
    });
    t.tokens += tokens;
    t.calls += 1;
    t.lastSeen = Date.now();
    if (meta.inputTokens) t.inputTokens += meta.inputTokens;
    if (meta.outputTokens) t.outputTokens += meta.outputTokens;
    t.models[model] = (t.models[model] || 0) + tokens;
    // USD estimate via registry pricing (best-effort, never throws)
    try {
      const { findModel } = require("../ai/registry-loader");
      const m = findModel(model);
      if (m && (m.costIn || m.costOut)) {
        const cost =
          ((meta.inputTokens || tokens) / 1e6) * (m.costIn || 0) + ((meta.outputTokens || 0) / 1e6) * (m.costOut || 0);
        t.estCostUsd = Math.round((t.estCostUsd + cost) * 1e6) / 1e6;
      }
    } catch (costErr) {
      if (global.YOY_DEBUG) console.debug("[Budget] cost estimate skipped:", costErr && costErr.message); // registry unavailable — tokens still counted
    }
  }

  // ── [C770 刀1] Threshold-crossing alert (observability ONLY — never gates) ──
  // Boss directive 2026-11-08: usage-layer optimization. Enforcement stays
  // soft: we record the crossing + warn once per boundary per cycle so spend
  // becomes visible without blocking any call path.
  _checkBudgetThresholds(model) {
    try {
      const budget = this.usageData.monthlyBudget;
      if (Number.isFinite(budget) && budget > 0) {
        const pct = (this.usageData.used / budget) * 100;
        if (!Array.isArray(this.usageData.budgetAlerts)) this.usageData.budgetAlerts = [];
        for (const threshold of [50, 80, 95, 100]) {
          const already = this.usageData.budgetAlerts.some((a) => a.threshold === threshold);
          if (pct >= threshold && !already) {
            const alert = {
              threshold,
              pct: Math.round(pct * 10) / 10,
              used: this.usageData.used,
              budget,
              model,
              at: new Date().toISOString(),
            };
            this.usageData.budgetAlerts.push(alert);
            logger.warn(
              `[Budget] ⚠️ ${threshold}% threshold crossed (used ${this.usageData.used}/${budget} = ${alert.pct}%) — observability alert, calls continue`,
            );
          }
        }
      }
    } catch (alertErr) {
      // Must log, never silent (W50 ratchet + C734 lesson) — alerting failure
      // must not break recording, but must also not be invisible.
      logger.warn(
        `[Budget] threshold alert failed (non-fatal): ${alertErr && alertErr.message ? alertErr.message : String(alertErr)}`,
      );
    }
  }

  async _recordUsageLocked(tokens, model, requestType, meta = null) {
    if (!this.usageData) {
      await this.load();
    }
    this._migrateLegacyTypoBucket();

    // [C773 2026-11-12] requestClass "internal" = platform infrastructure the
    // user never asked for (history compression summarizer was 63% of a real
    // month: 7.1M of 11.3M). It is OBSERVED (byModel + internalUsed) but never
    // charged against the user's budget gate.
    const isInternal = meta && meta.requestClass === "internal";
    // [C773] Cached-prompt discount: cached tokens are ~10% of the cost of fresh
    // tokens; billing them at full price triple-counts long system prompts
    // re-sent every tool-loop round. Gate counters bill only the non-cached part.
    const billedTokens = Math.max(0, tokens - (meta && meta.cachedTokens ? meta.cachedTokens : 0));

    if (isInternal) {
      this.usageData.internalUsed = (this.usageData.internalUsed || 0) + billedTokens;
      if (!this.usageData.internalByType) this.usageData.internalByType = {};
      this.usageData.internalByType[requestType] = (this.usageData.internalByType[requestType] || 0) + billedTokens;
    } else {
      // Update total used
      this.usageData.used += billedTokens;
    }

    // Update by model (observability — full tokens, both classes)
    if (!this.usageData.byModel[model]) {
      this.usageData.byModel[model] = 0;
    }
    this.usageData.byModel[model] += tokens;

    if (meta && meta.cachedTokens) {
      this.usageData.cachedTokensSaved = (this.usageData.cachedTokensSaved || 0) + meta.cachedTokens;
    }

    // Update by request type (gate-class only — internal has its own ledger)
    // R04: unknown request types used to be silently swallowed (template had a
    // typo `roal_step` and new callers like 'graduated_summarizer' never got
    // their own bucket). Auto-create the key instead — usage must never vanish.
    if (!this.usageData.byRequestType) this.usageData.byRequestType = {};
    if (this.usageData.byRequestType[requestType] === undefined) {
      this.usageData.byRequestType[requestType] = 0;
    }
    if (!isInternal) this.usageData.byRequestType[requestType] += billedTokens;

    // ── Tier 2: per-thread attribution + USD estimate (observability only) ──
    this._recordThreadAttribution(tokens, model, meta);

    // ── [C770 刀1] Threshold-crossing alert (observability ONLY — never gates) ──
    this._checkBudgetThresholds(model);

    await this.save();

    logger.debug(`[Budget] Recorded ${tokens} tokens for ${model} (${requestType})`);
  }

  /**
   * Tier 2: per-thread usage summary for UI display (read-only, never gates).
   * @param {string} threadId
   */
  getThreadUsage(threadId) {
    const t = this.usageData?.byThread?.[threadId];
    if (!t) return { tokens: 0, calls: 0, estCostUsd: 0, models: {} };
    return {
      tokens: t.tokens,
      calls: t.calls,
      inputTokens: t.inputTokens,
      outputTokens: t.outputTokens,
      estCostUsd: t.estCostUsd || 0,
      models: { ...t.models },
      firstSeen: t.firstSeen,
      lastSeen: t.lastSeen,
    };
  }

  /**
   * Get remaining budget info
   * @returns {Object} { used, limit, remaining, percentUsed, daysLeftInCycle }
   */
  async getRemainingBudget() {
    if (!this.usageData) {
      await this.load();
    }

    const now = new Date();
    const cycleEnd = new Date(this.usageData.cycleEnd);
    const daysLeft = Math.max(0, Math.ceil((cycleEnd - now) / (1000 * 60 * 60 * 24)));

    const limit = this.usageData.monthlyBudget;
    const used = this.usageData.used;
    const remaining = limit === Infinity ? Infinity : Math.max(0, limit - used);
    const percentUsed = limit === Infinity ? 0 : Math.round((used / limit) * 100);

    return {
      used,
      limit,
      remaining,
      percentUsed,
      daysLeftInCycle: daysLeft,
    };
  }

  /**
   * Pre-flight check before expensive calls
   * @param {number} estimatedTokens - Estimated tokens for the request
   * @returns {Object} { allowed, reason, suggestedModel }
   */
  async isWithinBudget(estimatedTokens = 1000) {
    await this._ensureLoaded();
    const remaining = this.usageData.monthlyBudget - this.usageData.used;

    // [P0 2026-11-12] Gate on the CONSTRUCTED tier (config identity), not the
    // disk-frozen usageData.tier stamp — that file is written by multiple
    // managers with divergent defaults and is a counter ledger, not an
    // identity source.
    if (this.tier === "free") {
      return {
        allowed: false,
        reason: "Free tier uses local AI only — no cloud token budget",
        suggestedModel: "local",
      };
    }
    if (this.tier === "power_user") {
      return { allowed: true, reason: "Power user — BYO API key, no budget limit", suggestedModel: null };
    }
    if (remaining <= 0) {
      return {
        allowed: false,
        reason: "Monthly token budget exhausted — please top up or wait for next cycle",
        suggestedModel: "local",
      };
    }
    if (remaining < estimatedTokens) {
      return { allowed: true, reason: "Low budget — switching to efficient model", suggestedModel: "claude-haiku" };
    }
    return { allowed: true, reason: "Within budget", suggestedModel: null };
  }

  /**
   * Get suggested model based on budget usage
   * @param {number} percentUsed - Current budget usage percentage
   * @returns {string|null} Suggested model tier
   */
  async getSuggestedModel(percentUsed) {
    if (percentUsed > 95) {
      return "local";
    } else if (percentUsed > 80) {
      return "cloud_basic";
    }
    return null;
  }

  /**
   * Determine if should downgrade to cheaper model
   * @param {string} requestComplexity - 'simple'|'medium'|'complex'
   * @returns {Object} { downgrade: bool, suggestedTier: 'cloud_premium'|'cloud_basic'|'local' }
   */
  async shouldDowngrade(requestComplexity = "medium") {
    await this._ensureLoaded();

    // [P0 2026-11-12] Same identity rule as isWithinBudget: constructed tier.
    if (this.tier === "power_user" || this.tier === "unlimited") {
      // [C771b]
      return { downgrade: false, suggestedTier: "cloud_premium" };
    }
    if (this.tier === "free") {
      return { downgrade: true, suggestedTier: "local" };
    }

    const percentUsed =
      this.usageData.monthlyBudget > 0 ? (this.usageData.used / this.usageData.monthlyBudget) * 100 : 0;

    if (percentUsed >= 95) {
      return { downgrade: true, suggestedTier: "local", reason: "Budget >95% — switching to local model" };
    }
    if (percentUsed >= 80) {
      return {
        downgrade: true,
        suggestedTier: "cloud_basic",
        reason: "Budget >80% — switching to efficient cloud model",
      };
    }
    if (requestComplexity === "simple" && percentUsed >= 60) {
      return {
        downgrade: true,
        suggestedTier: "cloud_basic",
        reason: "Simple request + budget >60% — using efficient model",
      };
    }
    return { downgrade: false, suggestedTier: "cloud_premium" };
  }

  /**
   * Get monthly usage report
   * @returns {Object} Usage summary for current month
   */
  async getMonthlyReport() {
    if (!this.usageData) {
      await this.load();
    }

    const budget = await this.getRemainingBudget();

    // [C771 刀2] Cost must come from the SAME source the per-thread attribution
    // already trusts (ai/registry-loader costIn/costOut). The old hardcoded
    // table below disagreed with the registry (glm-5.3 is 1.4/4.4 per 1M, not
    // the $5/M "default") so the headline spend number was both wrong AND
    // produced a different figure from byThread.estCostUsd for the same tokens.
    // Reporting real money must be accurate or it is worse than absent.
    // Observability only — nothing gates on these numbers.
    let estimatedCost = 0;
    let costSource = "registry";
    const unpricedModels = [];
    try {
      const { findModel } = require("../ai/registry-loader");
      for (const [model, tokens] of Object.entries(this.usageData.byModel)) {
        const m = findModel(model);
        const inRate = m && (m.costIn || m.costOut) ? m.costIn || 0 : null;
        const outRate = m && (m.costIn || m.costOut) ? m.costOut || 0 : null;
        if (inRate === null) {
          unpricedModels.push(model);
          continue;
        }
        // Report works on a single token total (no in/out split at this level)
        // so use a symmetric midpoint; per-thread rows keep the exact split.
        estimatedCost += (tokens / 1e6) * ((inRate + outRate) / 2);
      }
    } catch (regErr) {
      // Registry unavailable — fall back to the legacy static table, but say so.
      // A silent fallback would hide the reason the reported cost changed.
      logger.warn(
        `[Budget] registry pricing unavailable, using legacy table (non-fatal): ${regErr && regErr.message ? regErr.message : String(regErr)}`,
      );
      costSource = "legacy-fallback";
    }
    if (costSource === "legacy-fallback") {
      const costPerMToken = {
        "claude-sonnet": 15,
        "claude-haiku": 1.25,
        "gpt-4o": 15,
        "gpt-4o-mini": 0.6,
      };
      estimatedCost = 0;
      for (const [model, tokens] of Object.entries(this.usageData.byModel)) {
        const rate = costPerMToken[model];
        if (rate === undefined) {
          unpricedModels.push(model);
          continue;
        }
        estimatedCost += (tokens / 1000000) * rate;
      }
    }
    // Per-thread rollup (USD estimates accumulated at record() time).
    let estCostUsdByThread = 0;
    for (const t of Object.values(this.usageData.byThread || {})) {
      if (Number.isFinite(t.estCostUsd)) estCostUsdByThread += t.estCostUsd;
    }
    estCostUsdByThread = Math.round(estCostUsdByThread * 1e6) / 1e6;

    // Calculate efficiency (ROAL savings)
    const roalTokens = this.usageData.byRequestType.roar_step || this.usageData.byRequestType.roal_step || 0; // legacy data fallback
    const directTokens = this.usageData.byRequestType.direct || 0;
    const shortCircuitTokens = this.usageData.byRequestType.short_circuit || 0;
    const totalProcessed = roalTokens + directTokens + shortCircuitTokens;

    const efficiency = totalProcessed > 0 ? ((shortCircuitTokens / totalProcessed) * 100).toFixed(1) : 0;

    return {
      totalTokens: this.usageData.used,
      byModel: this.usageData.byModel,
      byRequestType: this.usageData.byRequestType,
      estimatedCost: estimatedCost.toFixed(2),
      costSource,
      unpricedModels,
      estCostUsdByThread,
      byThread: this.usageData.byThread || {},
      budgetAlerts: this.usageData.budgetAlerts || [],
      efficiency,
      percentUsed: budget.percentUsed,
      daysRemaining: budget.daysLeftInCycle,
    };
  }

  /**
   * Reset monthly usage (called on billing cycle reset)
   */
  async resetMonthly() {
    const now = new Date();
    const cycleEnd = this._monthEnd(now); // [P3-121] a cycle must not be born expired

    this.usageData = {
      tier: this.tier,
      cycleStart: now.toISOString(),
      cycleEnd: cycleEnd.toISOString(),
      monthlyBudget: this.monthlyBudget,
      used: 0,
      byModel: {},
      byRequestType: {
        roar_step: 0,
        direct: 0,
        short_circuit: 0,
        tool_call: 0,
      },
      history: this.usageData.history,
    };

    await this.save();
    logger.debug("[Budget] Monthly cycle reset complete");
  }

  /**
   * Format budget status for USAP injection
   * Only injects when >70% used as gentle awareness
   * @returns {string|null} Formatted budget status or null
   */
  formatForUSAP() {
    if (!this.usageData) return "";
    if (this.tier === "free") return "";
    if (this.tier === "power_user") return "";

    const percentUsed =
      this.usageData.monthlyBudget > 0 ? Math.round((this.usageData.used / this.usageData.monthlyBudget) * 100) : 0;

    // Only inject when >70% used — gentle awareness
    if (percentUsed < 70) return "";

    const remaining = Math.max(0, this.usageData.monthlyBudget - this.usageData.used);
    const daysLeft = this._getDaysLeftInCycle();

    return `Token budget: ${this._formatTokens(this.usageData.used)} / ${this._formatTokens(this.usageData.monthlyBudget)} used (${percentUsed}%) — ${daysLeft} days remaining in cycle`;
  }

  /**
   * Set tier and update budget
   * @param {string} tier - New tier
   */
  async setTier(tier) {
    this.tier = tier;
    this.monthlyBudget = this.getBudgetByTier(tier);

    if (this.usageData) {
      this.usageData.tier = tier;
      this.usageData.monthlyBudget = this.monthlyBudget;
      await this.save();
    }
  }

  // ── [C773 2026-11-12] Tier reconcile — persisted tier is a CACHE, not truth ──
  // Root cause of the triple budget-block: usage.json persisted "free" + 500K
  // budget from cycle creation (2026-10-31); runtime config never had a tier
  // field; the gate (shouldDowngrade) trusted the stale persisted tier forever.
  // Rule: explicit runtime tier always wins; otherwise BYO-key detection decides;
  // `used`/byModel/byRequestType counters are NEVER touched (money history).
  // Both live TBM instances (relay + agent) self-read the same config.json, so
  // they converge to the same tier — no write ping-pong is possible.
  _detectByoKeyTierSync() {
    if (this.apiKeys && this.apiKeys.some((k) => k && typeof k.key === "string" && k.key.length > 0)) {
      return true;
    }
    try {
      const cfgPath = getPath("legacyRootConfig", this.dataDir);
      const raw = require("fs").readFileSync(cfgPath, "utf-8");
      const cfg = JSON.parse(raw);
      const keys = cfg.apiKeys;
      return Array.isArray(keys) && keys.some((k) => k && typeof k.key === "string" && k.key.length > 0);
    } catch (_) {
      return false; // no config / unreadable → not BYO
    }
  }

  /**
   * A power_user (BYO key) has NO YOY-side token budget — isWithinBudget() says so
   * explicitly ("Power user — BYO API key, no budget limit") and _reconcileTier()
   * writes the -1/Infinity sentinel. But a row that was already stamped
   * tier=power_user with a FINITE budget from an older build is never reconciled
   * (the reconcile branch only fires when the persisted tier differs), so the stale
   * cap wins forever: used 21,228,962 against a 500,000 cap reads as 4245% used and
   * shouldDowngrade() answers "local" on every turn — the agent reports
   * "Token budget exhausted" permanently even though its keys are fine.
   *
   * Measured 2026-11-27: David (7260) and Eric (9260) both wedged this way for hours
   * while Brian/Grace/Hugo/Fay (budget null = Infinity) were unaffected.
   */
  async _normaliseStalePowerUserBudget() {
    if (!this.usageData || this.tier !== "power_user") return;
    const budget = this.usageData.monthlyBudget;
    if (!Number.isFinite(budget)) return; // already unlimited
    const used = Number(this.usageData.used) || 0;
    logger.warn(
      `[Budget] Stale finite budget on a BYO (power_user) row: monthlyBudget=${budget}, used=${used}. ` +
        `BYO keys have no YOY-side budget — normalising to unlimited.`,
    );
    // Follow the SAME in-memory convention as _reconcileTier(): -1 is the "unlimited"
    // sentinel and load() maps it to Infinity. Keeping one convention means the pinned
    // reconcile contract (c773) and this heal cannot disagree.
    this.usageData.monthlyBudget = -1;
    this.monthlyBudget = -1;
    try {
      await this.save();
    } catch (saveErr) {
      logger.debug(`[Budget] could not persist normalised budget: ${saveErr.message}`);
    }
  }

  async _reconcileTier() {
    if (!this.usageData) return;
    const persisted = this.usageData.tier;
    if (this.tierExplicit) {
      if (persisted !== this.tier) {
        logger.warn(`[Budget] Tier reconcile (explicit config): ${persisted} -> ${this.tier}`);
        this.usageData.tier = this.tier;
        this.usageData.monthlyBudget = this.tierBudgets[this.tier] === Infinity ? -1 : this.getBudgetByTier(this.tier);
        await this.save();
      }
      return;
    }
    if (this.tier == null) {
      const byo = this._detectByoKeyTierSync();
      const resolved = byo ? "power_user" : null;
      if (byo && persisted !== "power_user") {
        logger.warn(`[Budget] Tier reconcile (BYO key detected): ${persisted} -> power_user`);
        this.tier = "power_user";
        this.usageData.tier = "power_user";
        this.usageData.monthlyBudget = -1; // Infinity sentinel (normalized on load)
        await this.save();
      } else if (!byo && persisted == null) {
        // Brand-new machine, no keys, nothing persisted yet — persist free.
        this.tier = "free";
      }
      // !byo && persisted set → defer to persisted (another instance owns truth).
      return;
    }
    if (persisted !== this.tier) {
      logger.warn(`[Budget] Tier reconcile: ${persisted} -> ${this.tier}`);
      this.usageData.tier = this.tier;
      this.usageData.monthlyBudget =
        this.getBudgetByTier(this.tier) === Infinity ? -1 : this.getBudgetByTier(this.tier);
      await this.save();
    }
  }

  /**
   * Ensure usage data is loaded
   */
  async _ensureLoaded() {
    if (!this.usageData) {
      await this.load();
    }
  }

  /**
   * Format token count for display
   * @param {number} n - Token count
   * @returns {string} Formatted token count
   */
  _formatTokens(n) {
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}K`;
    return `${n}`;
  }

  /**
   * Get days left in current billing cycle
   * @returns {number} Days remaining
   */
  _getDaysLeftInCycle() {
    if (!this.usageData?.cycleEnd) return 30;
    const end = new Date(this.usageData.cycleEnd);
    const now = new Date();
    return Math.max(0, Math.ceil((end - now) / (1000 * 60 * 60 * 24)));
  }

  /**
   * Get usage object (alias for compatibility)
   */
  get usage() {
    return this.usageData;
  }

  /**
   * Check if loaded (alias for compatibility)
   */
  get loaded() {
    return this.usageData !== null;
  }
}

module.exports = TokenBudgetManager;
