/**
 * Approval Gateway — YOY AI Assistant
 * 
 * Manages the trust/safety system for email sending:
 * - Trust levels: draft-only → draft-suggest → trusted-senders → full-auto
 * - Draft queue with approve/reject/cancel
 * - Auto-send countdown for trusted senders
 * - Activity logging (append-only audit trail)
 * - Safety invariants that NEVER change
 * 
 * SAFETY INVARIANTS:
 * 1. Never send without a draft card in the UI
 * 2. Default trust level is always "draft-only"
 * 3. Full-auto requires 30+ approved sends to unlock
 * 4. Every send action is logged permanently
 * 5. User can always cancel within countdown window
 * 6. Disconnect removes all queued drafts
 * 7. Only 5 drafts can be queued at once
 * 8. No draft lives longer than 24 hours in queue
 * 9. Activity log is append-only, never deleted
 * 10. Trust level escalation requires explicit user action
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const logger = require('../runtime/logger.js');

const TRUST_LEVELS = {
  "draft-only": {
    name: "Draft Only",
    description: "YOY drafts emails but never sends without your explicit approval.",
    autoSend: false,
    requiresApproval: true,
    minApprovedSends: 0,
  },
  "draft-suggest": {
    name: "Draft + Suggest",
    description: "YOY proactively suggests drafts for incoming emails, you still approve.",
    autoSend: false,
    requiresApproval: true,
    minApprovedSends: 5,
  },
  "trusted-senders": {
    name: "Trusted Senders",
    description: "Auto-sends for your trusted contacts, drafts for everyone else.",
    autoSend: true,
    autoSendTrustedOnly: true,
    requiresApproval: false,
    minApprovedSends: 15,
  },
  "full-auto": {
    name: "Full Auto",
    description: "YOY can send emails automatically with a cancel window.",
    autoSend: true,
    autoSendTrustedOnly: false,
    requiresApproval: false,
    countdownSeconds: 10,
    minApprovedSends: 30,
  },
};

const MAX_QUEUED_DRAFTS = 5;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

class ApprovalGateway {
  constructor() {
    this._dataDir = null;
    this._config = null;
    this._sendFn = null;
    this._ipcSend = null;
    this._draftQueue = [];
    this._activityLog = [];
    this._trustedSenders = [];
    this._trustLevel = "draft-only";
    this._totalApprovedSends = 0;
    this._countdownTimers = {};
    this._initialized = false;
  }

  init({ dataDir, config, sendFn, ipcSend }) {
    this._dataDir = dataDir;
    this._config = config;
    this._sendFn = sendFn;
    this._ipcSend = ipcSend;

    // Invariant: init always starts from constructor defaults, never from a
    // previous dataDir's state.
    this._resetState();

    // Load persisted state
    this._loadState();

    // Clean expired drafts
    this._cleanExpiredDrafts();

    this._initialized = true;
    logger.debug("[ApprovalGateway] ✅ Initialized — trust level: " + this._trustLevel);
  }

  /**
   * Reset volatile state to constructor defaults (used by init).
   * Countdown timers are cleared to avoid leaked intervals after re-init.
   */
  _resetState() {
    if (this._countdownTimers) {
      for (const key of Object.keys(this._countdownTimers)) {
        this._cancelCountdown(key);
      }
    }
    this._draftQueue = [];
    this._activityLog = [];
    this._trustedSenders = [];
    this._trustLevel = "draft-only";
    this._totalApprovedSends = 0;
    this._countdownTimers = {};
  }

  updateConfig(config) {
    this._config = config;
  }

  // ── Submit Draft ────────────────────────────────────────────────────
  // Called by the draft engine when a draft is ready for review
  async submitDraft(draft) {
    this._ensureInit();

    if (!draft?.to) {
      return { success: false, error: "Draft must have a 'to' field." };
    }

    // Enforce queue limit
    if (this._draftQueue.length >= MAX_QUEUED_DRAFTS) {
      return { success: false, error: `Draft queue full (max ${MAX_QUEUED_DRAFTS}). Approve or reject existing drafts first.` };
    }

    const draftId = draft.id || ("draft_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8));
    const queuedDraft = {
      ...draft,
      id: draftId,
      status: "queued",
      queuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + DRAFT_TTL_MS).toISOString(),
    };

    this._draftQueue.push(queuedDraft);
    this._logActivity("draft-queued", queuedDraft);
    this._saveState();

    // Notify renderer
    this._notify("ai-assistant:event", {
      type: "draft-queued",
      draftId,
      to: queuedDraft.to,
      subject: queuedDraft.subject,
    });

    // Check if auto-send should trigger
    const trustInfo = TRUST_LEVELS[this._trustLevel];
    if (trustInfo?.autoSend) {
      const isTrusted = this._isTrustedSender(queuedDraft.to);
      // Single owner: countdown fires iff (trusted-only mode AND trusted) OR (any-sender mode)
      // (De Morgan merge of two previously duplicated branches — behaviour-identical truth table)
      if (!trustInfo.autoSendTrustedOnly || isTrusted) {
        this._startAutoSendCountdown(queuedDraft);
      }
    }

    return { success: true, draftId, status: queuedDraft.status };
  }

  // ── Approve Draft ──────────────────────────────────────────────────
  async approveDraft(draftId) {
    this._ensureInit();

    const draft = this._draftQueue.find(d => d.id === draftId);
    if (!draft) {
      return { success: false, error: "Draft not found in queue." };
    }
    if (draft.status === "sent") {
      return { success: false, error: "Draft already sent." };
    }

    // Cancel any active countdown
    this._cancelCountdown(draftId);

    try {
      const result = await this._sendDraft(draft);
      if (result.success) {
        draft.status = "sent";
        draft.sentAt = new Date().toISOString();
        draft.messageId = result.messageId;
        this._totalApprovedSends++;
        this._logActivity("email-sent", draft);

        // Remove from queue after successful send
        this._draftQueue = this._draftQueue.filter(d => d.id !== draftId);
        this._saveState();

        this._notify("ai-assistant:event", {
          type: "email-sent",
          draftId,
          to: draft.to,
          subject: draft.subject,
        });

        return { success: true, messageId: result.messageId };
      } else {
        draft.status = "send-failed";
        this._logActivity("email-send-failed", { ...draft, error: result.error });
        this._saveState();
        return { success: false, error: result.error };
      }
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── Reject Draft ───────────────────────────────────────────────────
  async rejectDraft(draftId) {
    this._ensureInit();

    const idx = this._draftQueue.findIndex(d => d.id === draftId);
    if (idx === -1) return { success: false, error: "Draft not found." };

    this._cancelCountdown(draftId);
    const draft = this._draftQueue[idx];
    draft.status = "rejected";
    draft.rejectedAt = new Date().toISOString();

    this._logActivity("email-discarded", draft);
    this._draftQueue.splice(idx, 1);
    this._saveState();

    return { success: true };
  }

  // ── Cancel Auto-Send ───────────────────────────────────────────────
  async cancelAutoSend(draftId) {
    this._cancelCountdown(draftId);

    const draft = this._draftQueue.find(d => d.id === draftId);
    if (draft) {
      draft.status = "queued";
      this._logActivity("auto-send-cancelled", draft);
      this._saveState();
    }

    return { success: true };
  }

  // ── Getters ─────────────────────────────────────────────────────────
  getQueuedDrafts() {
    return this._draftQueue.filter(d => d.status !== "sent" && d.status !== "rejected");
  }

  getDraftById(draftId) {
    return this._draftQueue.find(d => d.id === draftId) || null;
  }

  getTrustLevelInfo() {
    const info = TRUST_LEVELS[this._trustLevel];
    return {
      success: true,
      level: this._trustLevel,
      ...info,
      totalApprovedSends: this._totalApprovedSends,
      canEscalate: this._canEscalate(),
    };
  }

  setTrustLevel(level) {
    if (!TRUST_LEVELS[level]) {
      return { success: false, error: `Invalid trust level: ${level}. Valid: ${Object.keys(TRUST_LEVELS).join(", ")}` };
    }

    // Check escalation requirements
    const required = TRUST_LEVELS[level].minApprovedSends;
    if (this._totalApprovedSends < required && level !== "draft-only") {
      // Allow downgrading always, but check upgrade requirements
      const currentRequired = TRUST_LEVELS[this._trustLevel].minApprovedSends;
      if (required > currentRequired) {
        return {
          success: false,
          error: `Cannot escalate to "${level}" — requires ${required} approved sends (you have ${this._totalApprovedSends}).`,
        };
      }
    }

    this._trustLevel = level;
    this._logActivity("trust-level-changed", { level });
    this._saveState();

    return { success: true, level, info: TRUST_LEVELS[level] };
  }

  getTrustedSenders() {
    return this._trustedSenders;
  }

  addTrustedSender(email, level = "auto") {
    if (!email?.includes("@")) {
      return { success: false, error: "Valid email address required." };
    }

    const normalized = email.toLowerCase().trim();
    if (this._trustedSenders.some(s => (s.email || s).toLowerCase() === normalized)) {
      return { success: false, error: "Sender already trusted." };
    }

    this._trustedSenders.push({ email: normalized, addedAt: new Date().toISOString(), level });
    this._logActivity("trusted-sender-added", { email: normalized });
    this._saveState();

    return { success: true, email: normalized };
  }

  removeTrustedSender(email) {
    const normalized = email.toLowerCase().trim();
    const idx = this._trustedSenders.findIndex(s => (s.email || s).toLowerCase() === normalized);
    if (idx === -1) return { success: false, error: "Sender not found." };

    this._trustedSenders.splice(idx, 1);
    this._logActivity("trusted-sender-removed", { email: normalized });
    this._saveState();

    return { success: true };
  }

  getActivityLog(limit = 50) {
    return this._activityLog.slice(-limit).reverse();
  }

  getActivityStats() {
    const sent = this._activityLog.filter(a => a.type === "email-sent").length;
    const drafted = this._activityLog.filter(a => a.type === "draft-queued").length;
    const discarded = this._activityLog.filter(a => a.type === "email-discarded").length;
    const failed = this._activityLog.filter(a => a.type === "email-send-failed").length;
    return { totalSent: sent, totalDrafted: drafted, totalDiscarded: discarded, totalFailed: failed };
  }

  // ── Internal ────────────────────────────────────────────────────────

  _ensureInit() {
    if (!this._initialized) throw new Error("ApprovalGateway not initialized.");
  }

  _isTrustedSender(email) {
    const normalized = (email || "").toLowerCase().trim();
    return this._trustedSenders.some(s => {
      const trusted = (s.email || s).toLowerCase();
      return normalized === trusted || normalized.endsWith("@" + trusted.split("@")[1]);
    });
  }

  _canEscalate() {
    const currentMin = TRUST_LEVELS[this._trustLevel].minApprovedSends;
    const levels = Object.entries(TRUST_LEVELS).filter(([, info]) => info.minApprovedSends > currentMin);
    return levels.filter(([, info]) => this._totalApprovedSends >= info.minApprovedSends).map(([key]) => key);
  }

  _startAutoSendCountdown(draft) {
    const trustInfo = TRUST_LEVELS[this._trustLevel];
    const seconds = trustInfo.countdownSeconds || 10;

    draft.status = "countdown";
    this._notify("ai-assistant:event", {
      type: "auto-send-countdown",
      draftId: draft.id,
      seconds,
      to: draft.to,
      subject: draft.subject,
    });

    // Send countdown updates
    let remaining = seconds;
    const intervalId = setInterval(() => {
      remaining--;
      if (remaining > 0) {
        this._notify("ai-assistant:event", {
          type: "auto-send-countdown",
          draftId: draft.id,
          seconds: remaining,
        });
      }
    }, 1000);

    // Set the actual send timer
    this._countdownTimers[draft.id] = setTimeout(async () => {
      clearInterval(intervalId);
      delete this._countdownTimers[draft.id];
      try {
        await this.approveDraft(draft.id);
      } catch (e) {
        // W54: this callback had no owner for its rejection, so a throw from the
        // send path produced an unhandledRejection and the auto-send vanished
        // silently — the countdown finished and the user heard nothing.
        logger.error(`[ApprovalGateway] auto-send failed for draft ${draft.id}:`, e.message);
        this._notify("ai-assistant:event", {
          type: "auto-send-failed",
          draftId: draft.id,
          error: e.message,
        });
      }
    }, seconds * 1000);

    // Store interval for cleanup
    this._countdownTimers[draft.id + "_interval"] = intervalId;
  }

  _cancelCountdown(draftId) {
    if (this._countdownTimers[draftId]) {
      clearTimeout(this._countdownTimers[draftId]);
      delete this._countdownTimers[draftId];
    }
    if (this._countdownTimers[draftId + "_interval"]) {
      clearInterval(this._countdownTimers[draftId + "_interval"]);
      delete this._countdownTimers[draftId + "_interval"];
    }
  }

  async _sendDraft(draft) {
    if (!this._sendFn) {
      return { success: false, error: "Send function not configured." };
    }
    return this._sendFn({
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
      cc: draft.cc,
      bcc: draft.bcc,
      inReplyTo: draft.inReplyTo,
    });
  }

  _logActivity(type, data) {
    this._activityLog.push({
      type,
      timestamp: new Date().toISOString(),
      to: data?.to,
      subject: data?.subject,
      email: data?.email,
      level: data?.level,
      error: data?.error,
    });

    // Persist to disk (append-only)
    try {
      const logDir = getPath("aiAssistant", this._dataDir);
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
      const logPath = path.join(logDir, "activity-log.json");
      fs.writeFileSync(logPath, JSON.stringify(this._activityLog, null, 2), "utf-8");
    } catch (_) { /* non-fatal: don't block on log failure (best-effort append) */ }
  }

  _notify(event, data) {
    if (this._ipcSend) {
      try {
        this._ipcSend(event, data);
      } catch (_) { /* non-fatal: renderer may not be ready (best-effort notify) */ }
    }
  }

  _saveState() {
    try {
      const stateDir = getPath("aiAssistant", this._dataDir);
      if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });

      const state = {
        trustLevel: this._trustLevel,
        totalApprovedSends: this._totalApprovedSends,
        trustedSenders: this._trustedSenders,
        draftQueue: this._draftQueue.filter(d => d.status !== "sent" && d.status !== "rejected"),
      };

      fs.writeFileSync(path.join(stateDir, "gateway-state.json"), JSON.stringify(state, null, 2), "utf-8");
    } catch (e) {
      console.error("[ApprovalGateway] Failed to save state:", e);
    }
  }

  _loadState() {
    try {
      const statePath = path.join(getPath("aiAssistant", this._dataDir), "gateway-state.json");
      if (fs.existsSync(statePath)) {
        const state = JSON.parse(fs.readFileSync(statePath, "utf-8"));
        this._trustLevel = state.trustLevel || "draft-only";
        this._totalApprovedSends = state.totalApprovedSends || 0;
        this._trustedSenders = state.trustedSenders || [];
        this._draftQueue = state.draftQueue || [];
      }

      const logPath = path.join(getPath("aiAssistant", this._dataDir), "activity-log.json");
      if (fs.existsSync(logPath)) {
        this._activityLog = JSON.parse(fs.readFileSync(logPath, "utf-8"));
      }
    } catch (e) {
      console.error("[ApprovalGateway] Failed to load state:", e);
    }
  }

  _cleanExpiredDrafts() {
    const now = Date.now();
    this._draftQueue = this._draftQueue.filter(d => {
      const expires = new Date(d.expiresAt || 0).getTime();
      if (expires && expires < now) {
        this._logActivity("draft-expired", d);
        return false;
      }
      return true;
    });
  }
}

module.exports = new ApprovalGateway();
