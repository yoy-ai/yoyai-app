/**
 * Approval Gateway — YOY AI Assistant
 *
 * ONE rule for every outgoing email: YOY drafts, the user decides.
 *
 * There is no trust ladder, no unlock thresholds and no auto-send. Every send
 * is an explicit user action on a draft the user has seen.
 * (Boss directive 2026-12-20: the 4-level ladder — draft-only → draft-suggest
 *  → trusted-senders → full-auto with 5/15/30 approved-send gates — was removed,
 *  together with the trusted-senders auto-send and the 10s countdown.)
 *
 * - Draft queue with approve / reject
 * - Activity logging (append-only audit trail)
 *
 * SAFETY INVARIANTS:
 * 1. Never send without a draft the user has seen
 * 2. Nothing is ever sent automatically — every send is an explicit user action
 * 3. Every send action is logged permanently
 * 4. Disconnect removes all queued drafts
 * 5. Only 5 drafts can be queued at once
 * 6. No draft lives longer than 24 hours in queue
 * 7. Activity log is append-only, never deleted
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const logger = require("../runtime/logger.js");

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
    logger.debug("[ApprovalGateway] ✅ Initialized — every send needs the user's approval");
  }

  /**
   * Reset volatile state to constructor defaults (used by init).
   */
  _resetState() {
    this._draftQueue = [];
    this._activityLog = [];
  }

  updateConfig(config) {
    this._config = config;
  }

  // ── Submit Draft ────────────────────────────────────────────────────
  // Called by the draft engine when a draft is ready for review.
  // Nothing leaves YOY from here — the draft waits for the user's decision.
  async submitDraft(draft) {
    this._ensureInit();

    if (!draft?.to) {
      return { success: false, error: "Draft must have a 'to' field." };
    }

    // Enforce queue limit
    if (this._draftQueue.length >= MAX_QUEUED_DRAFTS) {
      return {
        success: false,
        error: `Draft queue full (max ${MAX_QUEUED_DRAFTS}). Approve or reject existing drafts first.`,
      };
    }

    const draftId = draft.id || "draft_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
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

    return { success: true, draftId, status: queuedDraft.status };
  }

  // ── Approve Draft ──────────────────────────────────────────────────
  // The ONLY path that sends an email. Always user-initiated.
  async approveDraft(draftId) {
    this._ensureInit();

    const id = this._draftIdOf(draftId);
    const draft = this._draftQueue.find((d) => d.id === id);
    if (!draft) {
      return { success: false, error: "Draft not found in queue." };
    }
    if (draft.status === "sent") {
      return { success: false, error: "Draft already sent." };
    }

    try {
      const result = await this._sendDraft(draft);
      if (result.success) {
        draft.status = "sent";
        draft.sentAt = new Date().toISOString();
        draft.messageId = result.messageId;
        this._logActivity("email-sent", draft);

        // Remove from queue after successful send
        this._draftQueue = this._draftQueue.filter((d) => d.id !== id);
        this._saveState();

        this._notify("ai-assistant:event", {
          type: "email-sent",
          draftId: id,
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

    const id = this._draftIdOf(draftId);
    const idx = this._draftQueue.findIndex((d) => d.id === id);
    if (idx === -1) return { success: false, error: "Draft not found." };

    const draft = this._draftQueue[idx];
    draft.status = "rejected";
    draft.rejectedAt = new Date().toISOString();

    this._logActivity("email-discarded", draft);
    this._draftQueue.splice(idx, 1);
    this._saveState();

    return { success: true };
  }

  // ── Getters ─────────────────────────────────────────────────────────
  getQueuedDrafts() {
    return this._draftQueue.filter((d) => d.status !== "sent" && d.status !== "rejected");
  }

  getDraftById(draftId) {
    const id = this._draftIdOf(draftId);
    return this._draftQueue.find((d) => d.id === id) || null;
  }

  /**
   * Edit a queued draft IN PLACE (the card's \u270F\uFE0F Edit button).
   * Never sends anything — approvalDraft() remains the only send path.
   * @returns {{success:boolean, draftId?:string, draft?:object, error?:string}}
   */
  updateDraft(draftId, patch) {
    this._ensureInit();
    const id = this._draftIdOf(draftId);
    const draft = this._draftQueue.find((d) => d.id === id);
    if (!draft) return { success: false, error: "Draft not found in queue." };
    if (!patch || typeof patch !== "object") return { success: false, error: "Nothing to update." };
    for (const k of ["to", "cc", "subject", "body"]) {
      if (typeof patch[k] === "string" && patch[k].trim()) draft[k] = patch[k].trim();
    }
    draft.updatedAt = new Date().toISOString();
    this._saveState();
    return { success: true, draftId: id, draft };
  }

  getActivityLog(limit = 50) {
    return this._activityLog.slice(-limit).reverse();
  }

  getActivityStats() {
    const sent = this._activityLog.filter((a) => a.type === "email-sent").length;
    const drafted = this._activityLog.filter((a) => a.type === "draft-queued").length;
    const discarded = this._activityLog.filter((a) => a.type === "email-discarded").length;
    const failed = this._activityLog.filter((a) => a.type === "email-send-failed").length;
    return { totalSent: sent, totalDrafted: drafted, totalDiscarded: discarded, totalFailed: failed };
  }

  // ── Internal ────────────────────────────────────────────────────────

  /**
   * Accept either a bare id ("draft_123") or an args object ({ draftId }, { id }).
   * The agent tool layer passes the whole args object, so both shapes must work —
   * otherwise "approve this draft" silently reports "Draft not found in queue."
   */
  _draftIdOf(draftId) {
    if (draftId && typeof draftId === "object") {
      return draftId.draftId || draftId.id || "";
    }
    return draftId;
  }

  _ensureInit() {
    if (!this._initialized) throw new Error("ApprovalGateway not initialized.");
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
      // [per-account reply routing 2026-12-22] which mailbox this draft came from
      accountId: draft.accountId || null,
    });
  }

  _logActivity(type, data) {
    this._activityLog.push({
      type,
      timestamp: new Date().toISOString(),
      to: data?.to,
      subject: data?.subject,
      email: data?.email,
      error: data?.error,
    });

    // Persist to disk (append-only)
    try {
      const logDir = getPath("aiAssistant", this._dataDir);
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
      const logPath = path.join(logDir, "activity-log.json");
      fs.writeFileSync(logPath, JSON.stringify(this._activityLog, null, 2), "utf-8");
    } catch (_) {
      /* non-fatal: don't block on log failure (best-effort append) */
    }
  }

  _notify(event, data) {
    if (this._ipcSend) {
      try {
        this._ipcSend(event, data);
      } catch (_) {
        /* non-fatal: renderer may not be ready (best-effort notify) */
      }
    }
  }

  _saveState() {
    try {
      const stateDir = getPath("aiAssistant", this._dataDir);
      if (!fs.existsSync(stateDir)) fs.mkdirSync(stateDir, { recursive: true });

      const state = {
        draftQueue: this._draftQueue.filter((d) => d.status !== "sent" && d.status !== "rejected"),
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
        // Legacy gateway-state.json files may still carry trustLevel /
        // totalApprovedSends / trustedSenders — the ladder is gone, ignore them.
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
    this._draftQueue = this._draftQueue.filter((d) => {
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
