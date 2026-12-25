/**
 * YOY Beta Feedback Module
 * Handles bug/suggestion reporting, local queue (offline support),
 * Supabase cloud sync, and deduplication.
 *
 * Pipeline: User → reportBug tool → local queue → Supabase → HQ agent triage
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");
const { getPath } = require("../runtime/paths");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const diagTrail = require("../runtime/diag-trail");

// ── Constants ──────────────────────────────────────────────────────────────
const MAX_REPORTS_PER_DAY = 5;
const REPORT_STATUSES = [
  "submitted", // Just received
  "triaged", // HQ agent classified
  "validated", // Confirmed real issue
  "approved", // Boss approved
  "fixed", // Bug fixed in code
  "released", // Fix shipped to users
  "rejected", // Not valid
];

class BetaFeedback {
  /**
   * @param {object} opts
   * @param {string} opts.dataDir - YOY data directory
   * @param {object} opts.supabase - SupabaseClient instance (from AccountManager)
   * @param {object} opts.accountManager - AccountManager instance (for auth check)
   */
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || "";
    this.supabase = opts.supabase || null;
    this.accountManager = opts.accountManager || null;
    this.queuePath = this.dataDir ? getPath("betaQueue", this.dataDir) : null;
    this.syncTimer = null;
    this._initialized = false;
  }

  // ── Initialisation ──────────────────────────────────────────────────────

  async initialize() {
    if (this._initialized) return;

    // Ensure queue file exists
    if (this.queuePath && !fs.existsSync(this.queuePath)) {
      writeJsonAtomicSync(this.queuePath, { pending: [], sent: [] });
    }

    // Start periodic sync (every 5 min)
    this.syncTimer = setInterval(() => this.syncQueue(), 5 * 60 * 1000);

    // Initial sync attempt
    setImmediate(() => this.syncQueue());

    this._initialized = true;
    logger.debug("[BetaFeedback] Initialised — queue ready, sync every 5 min");
  }

  destroy() {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    this._initialized = false;
  }

  // ── Auth Check ──────────────────────────────────────────────────────────

  _requireAuth() {
    if (!this.accountManager?.isLoggedIn) {
      return { ok: false, error: "Please sign in to submit feedback. YOY Menu → Account → Sign In." };
    }
    const user = this.accountManager.client?.user;
    if (!user?.id || !user?.email) {
      return { ok: false, error: "Account verification incomplete. Please sign in again." };
    }
    // Check email verification
    if (user.confirmed_at || user.email_confirmed_at || user.email?.includes("@")) {
      return { ok: true, user };
    }
    return { ok: false, error: "Please verify your email address first." };
  }

  // ── Report Builder ──────────────────────────────────────────────────────

  /**
   * Build a complete report from user input + auto-captured context.
   * @param {object} params
   * @param {string} params.type - "bug" | "suggestion" | "other"
   * @param {string} params.title - Short summary
   * @param {string} params.description - User's detailed description
   * @param {string[]} [params.stepsToReproduce] - Reproduction steps
   * @param {string} [params.expectedBehavior] - What should happen
   * @param {string} [params.actualBehavior] - What actually happened
   * @param {string} [params.screenshot] - Base64 screenshot
   * @param {string} [params.source] - "chat" | "shortcut" | "llm_auto"
   * @param {object} [params.autoCaptured] - Pre-captured system info (optional)
   * @returns {object} Report ready for queue + sync
   */
  buildReport(params) {
    const auth = this._requireAuth();
    if (!auth.ok) return { success: false, error: auth.error };

    const { user } = auth;
    const now = new Date().toISOString();

    // Auto-capture system context
    const autoCaptured = params.autoCaptured || this._captureSystemContext();

    // Build dedup hash (title + OS + version + category)
    const hashInput = [
      (params.title || "").toLowerCase().trim(),
      autoCaptured.os,
      autoCaptured.app_version,
      params.type,
    ].join("|");
    const dedupHash = crypto.createHash("sha256").update(hashInput).digest("hex").substring(0, 16);

    const report = {
      id: crypto.randomUUID(),
      report_type: params.type || "bug",
      status: "submitted",
      severity: "pending", // HQ agent will classify
      user_id: user.id,
      user_email: user.email,
      user_display_name: user.user_metadata?.display_name || null,
      title: params.title || "Untitled Report",
      description: params.description || "",
      steps_to_reproduce: params.stepsToReproduce || [],
      expected_behavior: params.expectedBehavior || null,
      actual_behavior: params.actualBehavior || null,
      llm_summary: null, // HQ agent fills this
      auto_captured: autoCaptured,
      screenshot: params.screenshot || null,
      dedup_hash: dedupHash,
      source: params.source || "chat",
      created_at: now,
      updated_at: now,
    };

    return { success: true, report };
  }

  /**
   * Capture current system context automatically.
   */
  _captureSystemContext() {
    const pkg = this._getAppVersion();
    return {
      os: `${os.type()} ${os.release()}`,
      os_platform: os.platform(),
      os_arch: os.arch(),
      app_version: pkg.version || "unknown",
      timestamp: new Date().toISOString(),
      memory_usage: `${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`,
      cpu_count: os.cpus().length,
      free_memory: `${Math.round(os.freemem() / 1024 / 1024)}MB`,
      uptime_minutes: Math.round(process.uptime() / 60),
      // ── traceability additions ───────────────────────────────────────────
      // Env facts alone cannot tell HQ what the user was DOING when it broke.
      runtime: {
        node: process.versions.node || null,
        electron: process.versions.electron || null,
        chrome: process.versions.chrome || null,
      },
      locale: process.env.LC_ALL || process.env.LANG || null,
      // last N lines of main.log — the actual runtime story, redacted
      log_tail: this._tailMainLog(40),
      // last few tool actions + errors (bounded, in-memory)
      diag: diagTrail.snapshot(),
    };
  }

  /**
   * Last `lines` lines of {dataDir}/system/logs/main.log, redacted.
   * Reads only the tail of the file (never the whole thing) and never throws.
   */
  _tailMainLog(lines) {
    try {
      if (!this.dataDir) return null;
      const file = path.join(getPath("logs", this.dataDir), "main.log");
      if (!fs.existsSync(file)) return null;
      const st = fs.statSync(file);
      const WINDOW = 64 * 1024;
      const start = Math.max(0, st.size - WINDOW);
      const len = st.size - start;
      if (len <= 0) return null;
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        const text = buf
          .toString("utf8")
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-lines)
          .map((l) => diagTrail.redact(l, 400))
          .join("\n");
        return text.length > 6000 ? text.slice(-6000) : text;
      } finally {
        fs.closeSync(fd);
      }
    } catch (_e) {
      return null;
    }
  }

  _getAppVersion() {
    try {
      const pkgPath = path.join(__dirname, "../../package.json");
      return JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    } catch {
      return { version: "unknown" };
    }
  }

  // ── Rate Limiting ───────────────────────────────────────────────────────

  _getTodayReportCount() {
    if (!this.queuePath) return 0;
    try {
      const queue = JSON.parse(fs.readFileSync(this.queuePath, "utf8"));
      const today = new Date().toISOString().split("T")[0];
      const all = [...(queue.pending || []), ...(queue.sent || [])];
      return all.filter((r) => r.created_at?.startsWith(today)).length;
    } catch {
      return 0;
    }
  }

  _checkRateLimit() {
    const count = this._getTodayReportCount();
    if (count >= MAX_REPORTS_PER_DAY) {
      return {
        ok: false,
        error: `Daily limit reached (${MAX_REPORTS_PER_DAY} reports/day). Try again tomorrow.`,
      };
    }
    return { ok: true, remaining: MAX_REPORTS_PER_DAY - count - 1 };
  }

  // ── Local Queue ─────────────────────────────────────────────────────────

  /**
   * Add report to local queue (works offline).
   */
  enqueue(report) {
    if (!this.queuePath) return { success: false, error: "No data directory configured" };

    const rateLimit = this._checkRateLimit();
    if (!rateLimit.ok) return { success: false, error: rateLimit.error };

    try {
      const queue = JSON.parse(fs.readFileSync(this.queuePath, "utf8"));
      queue.pending.push(report);
      // Atomic (pid+ts+rand temp) — a bare O_TRUNC write here tore the whole
      // beta-feedback queue on crash/AV-lock mid-write (AME batch port 2026-10-31).
      writeJsonAtomicSync(this.queuePath, queue);

      logger.debug(`[BetaFeedback] Report queued: ${report.id} (${report.report_type})`);
      return { success: true, id: report.id, remaining: rateLimit.remaining };
    } catch (e) {
      console.error("[BetaFeedback] Queue write failed:", e.message);
      return { success: false, error: "Failed to save report locally" };
    }
  }

  /**
   * Map a locally-queued report to a row PostgREST will accept.
   *
   * The queue keeps the rich shapes the model produced: `auto_captured` is
   * the whole diagnostics object and `steps_to_reproduce` is an array.
   * The beta_reports columns are scalar (boolean + text), so posting those
   * shapes verbatim made every sync fail with a 400 and the queue never
   * drained. Scalarise here, keep the full diagnostics in `diagnostics`
   * (jsonb), and drop `updated_at` (no such column in the schema).
   */
  _toDbRow(report) {
    const diag = report.auto_captured;
    const isObj = !!diag && typeof diag === "object";
    const steps = report.steps_to_reproduce;
    return {
      id: report.id,
      report_type: report.report_type,
      status: report.status,
      severity: report.severity,
      user_id: report.user_id,
      user_email: report.user_email,
      user_display_name: report.user_display_name,
      title: report.title,
      description: report.description,
      steps_to_reproduce: Array.isArray(steps) ? steps.join("\n") : steps || null,
      expected_behavior: report.expected_behavior,
      actual_behavior: report.actual_behavior,
      llm_summary: report.llm_summary,
      auto_captured: Boolean(diag),
      diagnostics: isObj ? JSON.stringify(diag) : null,
      dedup_hash: report.dedup_hash,
      source: report.source,
      app_version: (isObj && diag.app_version) || null,
      platform: (isObj && diag.os_platform) || null,
      created_at: report.created_at,
    };
  }

  /**
   * Sync pending reports to Supabase.
   */
  async syncQueue() {
    if (!this.supabase || !this.accountManager?.isLoggedIn) return;
    if (!this.queuePath || !fs.existsSync(this.queuePath)) return;

    try {
      const queue = JSON.parse(fs.readFileSync(this.queuePath, "utf8"));
      const pending = queue.pending || [];
      if (pending.length === 0) return;

      logger.debug(`[BetaFeedback] Syncing ${pending.length} pending report(s)...`);

      const synced = [];
      const failed = [];

      for (const report of pending) {
        try {
          await this.supabase.insert("beta_reports", this._toDbRow(report));
          synced.push(report.id);
        } catch (e) {
          logger.debug(`[BetaFeedback] Sync failed for ${report.id}: ${e.message}`);
          // Check if it's a duplicate (409 or unique constraint)
          if (e.message.includes("duplicate") || e.message.includes("23505")) {
            synced.push(report.id); // Already in cloud, remove from queue
          } else {
            failed.push(report);
          }
        }
      }

      // Update queue file
      queue.pending = failed;
      queue.sent = [...(queue.sent || []), ...synced.map((id) => ({ id, synced_at: new Date().toISOString() }))];
      // Keep only last 100 sent records
      if (queue.sent.length > 100) queue.sent = queue.sent.slice(-100);
      // Atomic replace so a crash mid-write cannot truncate the queue.
      writeJsonAtomicSync(this.queuePath, queue);

      if (synced.length > 0) {
        logger.debug(`[BetaFeedback] Synced ${synced.length}/${pending.length} reports`);
      }
    } catch (e) {
      console.error("[BetaFeedback] Sync error:", e.message);
    }
  }

  // ── Submit (build + enqueue + sync) ─────────────────────────────────────

  /**
   * Main entry point — builds report, queues locally, attempts cloud sync.
   * @param {object} params - Same as buildReport params
   * @returns {object} { success, id, message }
   */
  async submitReport(params) {
    // Step 1: Auth check
    const auth = this._requireAuth();
    if (!auth.ok) return { success: false, error: auth.error };

    // Step 2: Rate limit
    const rateLimit = this._checkRateLimit();
    if (!rateLimit.ok) return { success: false, error: rateLimit.error };

    // Step 3: Build report
    const buildResult = this.buildReport(params);
    if (!buildResult.success) return buildResult;

    const { report } = buildResult;

    // Step 4: Validate minimum quality
    const quality = this._validateQuality(report);
    if (!quality.ok) {
      return {
        success: false,
        error: `Report needs more detail: ${quality.reason}`,
      };
    }

    // Step 5: Enqueue locally
    const enqueueResult = this.enqueue(report);
    if (!enqueueResult.success) return enqueueResult;

    // Step 6: Attempt immediate cloud sync
    setImmediate(() => this.syncQueue());

    return {
      success: true,
      id: report.id,
      message: `Report submitted! (${report.report_type}) We'll review it within 24 hours. You have ${rateLimit.remaining} report(s) left today.`,
    };
  }

  /**
   * Quality gate — ensure report has enough substance.
   */
  _validateQuality(report) {
    const desc = (report.description || "").trim();
    const title = (report.title || "").trim();

    if (title.length < 5) {
      return { ok: false, reason: "Title is too short. Please provide a brief summary (at least 5 characters)." };
    }
    if (desc.length < 10) {
      return { ok: false, reason: "Description is too short. Please describe what happened in more detail." };
    }
    // Check for very generic reports
    const generic = ["app bad", "not working", "broken", "fix it", "error"];
    if (generic.some((g) => desc.toLowerCase() === g)) {
      return {
        ok: false,
        reason:
          "That's too vague. Please include what you were doing when the issue occurred, and what you expected to happen.",
      };
    }
    return { ok: true };
  }

  // ── User Stats ──────────────────────────────────────────────────────────

  /**
   * Get current user's feedback stats (from Supabase or local queue).
   */
  async getUserStats() {
    const auth = this._requireAuth();
    if (!auth.ok) return { success: false, error: auth.error };

    try {
      if (this.supabase) {
        const reports = await this.supabase.query("beta_reports", {
          select: "id,status,report_type,created_at",
          filter: `user_id=eq.${auth.user.id}&order=created_at.desc&limit=50`,
        });

        return {
          success: true,
          total_reports: reports?.length || 0,
          reports: reports || [],
        };
      }
    } catch (e) {
      logger.debug("[BetaFeedback] Stats fetch failed:", e.message);
    }

    // Fallback: local queue stats
    try {
      const queue = JSON.parse(fs.readFileSync(this.queuePath, "utf8"));
      const all = [...(queue.pending || []), ...(queue.sent || [])];
      return {
        success: true,
        total_reports: all.length,
        reports: all.map((r) => ({ id: r.id, status: r.status, report_type: r.report_type, created_at: r.created_at })),
        offline: true,
      };
    } catch {
      return { success: true, total_reports: 0, reports: [] };
    }
  }
}

module.exports = { BetaFeedback };
