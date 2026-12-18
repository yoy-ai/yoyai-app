const logger = require("../runtime/logger.js");
// ── Email Sync + OAuth + AI Assistant + Approval Memory IPC Handlers ────────
// Extracted from main.js — Wave 3 Monolith Extraction

const { applyEmailSyncOAuthZone } = require("./email-handlers-sync-oauth");
const { addApprovedTool, removeApprovedTool } = require("../main/approval-memory");
module.exports = function registerEmailHandlers(ipcMain, deps) {
  const {
    loadConfig,
    saveConfig,
    DATA_DIR,
    getDATA_DIR,
    getPath,
    BrowserWindow,
    path,
    fs,
    fileAgent,
    gmailSync,
    gmailOAuth,
    detectProvider,
    listProviders,
    getProviderSettings,
    sessionTrustedTools,
  } = deps;

  // ── Single owner for the IPC failure envelope ────────────────────────────
  // 21 handlers hand-rolled `return { success: false, error: e.message }`.
  // Whenever the throw was not an Error (a string, a null, or an Error with an
  // empty message) every copy produced error: undefined — a failed call the UI
  // can only render as "unknown error". One owner: Error throws keep the exact
  // same text, everything else gets a real one, and the warn fires only in that
  // previously-silent branch (zero new noise on the healthy path).
  const _fail = (channel, err) => {
    const hasMessage = err && typeof err.message === "string" && err.message.length > 0;
    if (!hasMessage) console.warn(`[Email] ${channel}: non-Error throw: ${String(err)}`);
    return { success: false, error: hasMessage ? err.message : String(err) };
  };

  // ── AI Assistant modules — real implementations ───────────────────────
  const emailIntelligence = require("../email/email-intelligence");
  const voiceLearning = require("../email/voice-learning");
  const draftEngine = require("../email/draft-engine");
  const approvalGateway = require("../email/approval-gateway");
  const accountManager = require("../email/account-manager");
  const calendarIntelligence = require("../calendar/calendar-intelligence");

  // Initialize AI assistant modules (lazy — only when email is connected)
  let _aiAssistantInitialized = false;
  function _initAIAssistant() {
    if (_aiAssistantInitialized) return;
    const cfg = loadConfig();
    const dataDir = typeof getDATA_DIR === "function" ? getDATA_DIR() : DATA_DIR;

    emailIntelligence.init({ dataDir, config: cfg });
    voiceLearning.init({ dataDir, config: cfg });
    calendarIntelligence.initCalendarIntelligence({ config: cfg, dataDir });
    approvalGateway.init({
      dataDir,
      config: cfg,
      sendFn: async (draft) => {
        const emailCfg = cfg.integrations?.email || cfg.connectors?.email;
        if (!emailCfg?.email) return { success: false, error: "Email not connected." };

        const nodemailer = require("nodemailer");
        const transporter = nodemailer.createTransport({
          host: emailCfg.smtpHost || "smtp.gmail.com",
          port: emailCfg.smtpPort || 465,
          secure: emailCfg.smtpSecure !== false,
          auth: {
            user: emailCfg.email,
            pass: emailCfg.password || emailCfg.appPassword,
          },
        });

        const info = await transporter.sendMail({
          from: emailCfg.email,
          to: draft.to,
          subject: draft.subject,
          text: draft.body,
          html: draft.html || null,
        });

        return { success: true, messageId: info.messageId };
      },
    });

    _aiAssistantInitialized = true;
  }

  // Initialize draft engine lazily
  function _initDraftEngine() {
    _initAIAssistant();
    const cfg = loadConfig();
    draftEngine.init({ config: cfg });
    voiceLearning.init({ dataDir: DATA_DIR, getDATA_DIR, config: cfg });
  }

  // Wire draft engine's execution function after relay starts
  function wireAIAssistantExecutionFn(executionFn) {
    _initAIAssistant();
    draftEngine.init({ executionFn, config: loadConfig() });
  }

  // Expose globally so relay.js can wire it after YAR init
  global.wireAIAssistantExecutionFn = wireAIAssistantExecutionFn;
  // Expose AI assistant modules for tool-executor access
  Object.defineProperty(global, "emailIntelligence", { get: () => emailIntelligence, configurable: true });
  Object.defineProperty(global, "draftEngine", { get: () => draftEngine, configurable: true });
  Object.defineProperty(global, "calendarIntelligence", { get: () => calendarIntelligence, configurable: true });
  Object.defineProperty(global, "approvalGateway", { get: () => approvalGateway, configurable: true });
  Object.defineProperty(global, "voiceLearning", { get: () => voiceLearning, configurable: true });

  // ── Email Sync + OAuth IPC handlers — carved to email-handlers-sync-oauth.js [AME u309]
  applyEmailSyncOAuthZone(ipcMain, {
    loadConfig,
    saveConfig,
    DATA_DIR,
    getDATA_DIR,
    getPath,
    BrowserWindow,
    path,
    fs,
    fileAgent,
    gmailSync,
    gmailOAuth,
    detectProvider,
    listProviders,
    getProviderSettings,
    sessionTrustedTools,
    // Bridge to the IMAP connector's encrypted credential store (wired in ipc-wiring.js).
    // The keys above are listed by hand — a key missing here never reaches the zone.
    loadImapCredentials: deps.loadImapCredentials,
    accountManager,
    emailIntelligence,
    voiceLearning,
    draftEngine,
    approvalGateway,
    calendarIntelligence,
  });
  // ── AI Assistant — Email & Calendar Intelligence ─────────────────────
  ipcMain.handle("ai:get-email-summary", async (_, opts) => {
    _initAIAssistant();
    opts = opts || {};
    opts._tagFor = (id) => accountManager.tagFor(id);
    return emailIntelligence.getSmartSummary(opts);
  });

  ipcMain.handle("ai:classify-email", async (_, email) => {
    _initAIAssistant();
    return emailIntelligence.classifyEmail(email);
  });

  ipcMain.handle("ai:extract-actions", async (_, emails) => {
    _initAIAssistant();
    return emailIntelligence.extractActionItems(emails);
  });

  ipcMain.handle("ai:search-emails", async (_, query) => {
    _initAIAssistant();
    return emailIntelligence.searchEmails(query);
  });

  ipcMain.handle("ai:get-contact-insights", async (_, emails) => {
    _initAIAssistant();
    return emailIntelligence.getContactInsights(emails);
  });

  // --- Voice Learning IPC ---
  ipcMain.handle("ai:learn-voice", async (_, opts) => {
    _initAIAssistant();
    const result = await voiceLearning.learnVoice(opts);
    if (result.success) {
      const cfg = loadConfig();
      if (!cfg.aiAssistant) cfg.aiAssistant = {};
      if (!cfg.aiAssistant.email) cfg.aiAssistant.email = {};
      cfg.aiAssistant.email.voiceProfile = result.voiceProfile;
      saveConfig(cfg);
    }
    return result;
  });

  // --- Draft Engine IPC ---
  ipcMain.handle("ai:draft-reply", async (_, opts) => {
    _initDraftEngine();
    return draftEngine.draftReply(opts);
  });

  ipcMain.handle("ai:draft-new-email", async (_, opts) => {
    _initDraftEngine();
    return draftEngine.draftNew(opts);
  });

  ipcMain.handle("ai:refine-draft", async (_, opts) => {
    _initDraftEngine();
    // [#925] DraftEngine's method is refineDraft() — refine() never existed (silent TypeError before this fix)
    return draftEngine.refineDraft(opts);
  });

  ipcMain.handle("ai:submit-draft", async (_, draft) => {
    _initDraftEngine();
    // [#925] draft queue lives on approvalGateway (same as approve/reject/cancel below)
    return approvalGateway.submitDraft(draft);
  });

  ipcMain.handle("ai:approve-draft", async (_, draftId) => {
    _initDraftEngine();
    return approvalGateway.approveDraft(draftId);
  });

  ipcMain.handle("ai:reject-draft", async (_, draftId) => {
    _initDraftEngine();
    return approvalGateway.rejectDraft(draftId);
  });

  ipcMain.handle("ai:cancel-auto-send", async (_, draftId) => {
    _initDraftEngine();
    return approvalGateway.cancelAutoSend(draftId);
  });

  ipcMain.handle("ai:get-queued-drafts", async () => {
    _initDraftEngine();
    // [#925] queued-drafts list lives on approvalGateway, not draftEngine
    return approvalGateway.getQueuedDrafts();
  });

  ipcMain.handle("ai:trigger-morning-briefing", async () => {
    try {
      const { triggerMorningBriefing } = require("../runtime/routine-agent/morning-briefing");
      const result = await triggerMorningBriefing();
      return { success: true, briefing: result };
    } catch (err) {
      return _fail("ai:trigger-morning-briefing", err);
    }
  });

  // --- AI Assistant Settings IPC ---
  ipcMain.handle("ai:get-settings", async () => {
    const cfg = loadConfig();
    return {
      success: true,
      settings: cfg.aiAssistant || { email: {}, calendar: {}, safety: {} },
    };
  });

  ipcMain.handle("ai:save-settings", async (_, settings) => {
    const cfg = loadConfig();
    cfg.aiAssistant = { ...cfg.aiAssistant, ...settings };
    saveConfig(cfg);
    _initAIAssistant();
    if (emailIntelligence && typeof emailIntelligence.updateConfig === "function") {
      emailIntelligence.updateConfig(cfg);
    }
    if (calendarIntelligence && typeof calendarIntelligence.updateConfig === "function") {
      calendarIntelligence.updateConfig(cfg);
    }
    return { success: true };
  });

  // ── Approval Memory — permanently trusted tools ──────────────────────
  ipcMain.handle("get-approved-tools", () => {
    const cfg = loadConfig();
    return cfg.approvedTools || [];
  });

  ipcMain.handle("save-approved-tool", (_, toolName, toolArgs) => {
    // [2026-11-23 10:35 code review] This used to answer {success:true} unconditionally: it pushed the tool, called
    // saveConfig, and threw the result away. saveConfig reports {success:false} when the write fails (read-only dir, locked
    // keyring, full disk), so the user got "Always allow" confirmed while nothing reached the disk - and the next turn
    // asked again. Owned by src/main/approval-memory.js so the failure path is testable.
    const cfg = loadConfig();
    const res = addApprovedTool(cfg, toolName, (next) => saveConfig(next), toolArgs);
    if (res.success) logger.debug(`[ApprovalMemory] Permanently trusted: ${toolName}`);
    else logger.warn(`[ApprovalMemory] NOT trusted (write failed): ${toolName} — ${res.error}`);
    return res;
  });

  ipcMain.handle("remove-approved-tool", (_, toolName) => {
    // Same honesty for revocation: a revoke that did not reach the disk is not a revoke.
    const cfg = loadConfig();
    const res = removeApprovedTool(cfg, toolName, (next) => saveConfig(next));
    if (!res.success) logger.warn(`[ApprovalMemory] revoke failed for ${toolName}: ${res.error}`);
    return res;
  });

  ipcMain.handle("reset-approved-tools", () => {
    const cfg = loadConfig();
    const permanentCount = (cfg.approvedTools || []).length;
    const sessionCount = sessionTrustedTools.size;
    cfg.approvedTools = [];
    // A reset that did not reach the disk is not a reset: loadConfig() re-reads from disk, so a failed write leaves
    // every approval in place. Answer honestly and keep session trust (clearing it would fake half a revoke).
    const saved = saveConfig(cfg);
    if (saved && saved.success === false) {
      logger.warn(`[ApprovalMemory] Full reset FAILED — approvals were NOT cleared: ${saved.error}`);
      return { success: false, error: saved.error || "config write failed", clearedPermanent: 0, clearedSession: 0 };
    }
    sessionTrustedTools.clear();
    logger.debug(
      `[ApprovalMemory] Full reset: cleared ${permanentCount} permanent + ${sessionCount} session approvals`,
    );
    return { success: true, clearedPermanent: permanentCount, clearedSession: sessionCount };
  });

  // ── Browser Agent Profile ────────────────────────────────────────────
  ipcMain.handle("get-browser-agent-profile", () => {
    try {
      const cfg = loadConfig();
      return cfg.browserAgentProfile || {};
    } catch (e) {
      return {};
    }
  });

  ipcMain.handle("save-browser-agent-profile", (_, profile) => {
    try {
      const cfg = loadConfig();
      cfg.browserAgentProfile = profile || {};
      saveConfig(cfg);
      return { success: true, profile: cfg.browserAgentProfile };
    } catch (e) {
      return _fail("save-browser-agent-profile", e);
    }
  });

  // ── Price Monitors ───────────────────────────────────────────────────
  ipcMain.handle("get-price-monitors", () => {
    try {
      const cfg = loadConfig();
      return cfg.priceMonitors || [];
    } catch (e) {
      return [];
    }
  });

  ipcMain.handle("save-price-monitors", (_, monitors) => {
    try {
      const cfg = loadConfig();
      cfg.priceMonitors = monitors || [];
      saveConfig(cfg);
      return { success: true };
    } catch (e) {
      return _fail("save-price-monitors", e);
    }
  });
  // ── Voice Profile IPC ───────────────────────────────────────────────
  ipcMain.handle("ai:get-voice-profile", async () => {
    _initAIAssistant();
    const profile = voiceLearning.getProfile();
    return { success: true, profile, learned: !!profile };
  });

  ipcMain.handle("ai:get-style-prompt", async () => {
    _initAIAssistant();
    return { success: true, stylePrompt: voiceLearning.getStylePrompt() };
  });

  ipcMain.handle("ai:get-draft", async (_, draftId) => {
    _initAIAssistant();
    const draft = approvalGateway.getDraftById(draftId);
    return { success: !!draft, draft };
  });

  // ── Trust Level IPC ─────────────────────────────────────────────────
  ipcMain.handle("ai:get-trust-level", async () => {
    _initAIAssistant();
    return approvalGateway.getTrustLevelInfo();
  });

  ipcMain.handle("ai:set-trust-level", async (_, level) => {
    _initAIAssistant();
    const result = approvalGateway.setTrustLevel(level);
    if (result.success) {
      const cfg = loadConfig();
      if (!cfg.aiAssistant) cfg.aiAssistant = {};
      if (!cfg.aiAssistant.email) cfg.aiAssistant.email = {};
      cfg.aiAssistant.email.trustLevel = level;
      saveConfig(cfg);
    }
    return result;
  });

  ipcMain.handle("ai:get-trusted-senders", async () => {
    _initAIAssistant();
    return { success: true, senders: approvalGateway.getTrustedSenders() };
  });

  ipcMain.handle("ai:add-trusted-sender", async (_, { email, level }) => {
    _initAIAssistant();
    const result = approvalGateway.addTrustedSender(email, level);
    if (result.success) {
      const cfg = loadConfig();
      saveConfig(cfg);
    }
    return result;
  });

  ipcMain.handle("ai:remove-trusted-sender", async (_, email) => {
    _initAIAssistant();
    const result = approvalGateway.removeTrustedSender(email);
    if (result.success) {
      saveConfig(loadConfig());
    }
    return result;
  });

  // ── Activity Log IPC ────────────────────────────────────────────────
  ipcMain.handle("ai:get-activity-log", async (_, limit) => {
    _initAIAssistant();
    return { success: true, log: approvalGateway.getActivityLog(limit), stats: approvalGateway.getActivityStats() };
  });

  // ── Calendar Intelligence IPC ───────────────────────────────────────
  ipcMain.handle("ai:get-upcoming-events", async (_, opts) => {
    _initAIAssistant();
    return calendarIntelligence.getUpcomingEvents(opts);
  });

  ipcMain.handle("ai:get-today-schedule", async () => {
    _initAIAssistant();
    return calendarIntelligence.getTodaySchedule();
  });

  ipcMain.handle("ai:get-meeting-prep", async (_, opts) => {
    _initAIAssistant();
    const eventId = typeof opts === "string" ? opts : opts?.eventId;
    return calendarIntelligence.getMeetingPrep(eventId);
  });

  ipcMain.handle("ai:find-free-slots", async (_, opts) => {
    _initAIAssistant();
    return calendarIntelligence.findFreeSlots(opts?.date, opts?.durationMinutes, opts?.workHours);
  });

  ipcMain.handle("ai:check-calendar-conflicts", async (_, opts) => {
    _initAIAssistant();
    return calendarIntelligence.checkConflicts(opts?.startTime, opts?.endTime);
  });

  ipcMain.handle("ai:create-calendar-event", async (_, event) => {
    _initAIAssistant();
    return calendarIntelligence.createEvent(event);
  });

  // ── Email Digest Engine (Wave 1 — proactive daily briefing) ───────────
  const { DigestEngine } = require("../email/digest-engine");
  // [2026-10-13 fix] dataDir for Wave 3-6 engines — was an undefined bare
  // identifier (ReferenceError at boot). Resolve via paths registry.
  const dataDir =
    typeof getPath === "function" ? getPath("data") : typeof DATA_DIR !== "undefined" ? DATA_DIR : undefined;
  // ── Follow-up Engine (Wave 3 — unanswered sent mail tracker) ──────────
  const { FollowupEngine } = require("../email/followup-engine");
  const followupEngine = new FollowupEngine({
    // [2026-11-08 fix #925-4] _emailArchiveDir is a resolved STRING property on
    // emailIntelligence (set in init(), see email-intelligence.js L46-51) — not a
    // method. Calling it as a function threw TypeError whenever it was truthy.
    getEmailArchiveDir: () =>
      emailIntelligence && emailIntelligence._emailArchiveDir ? emailIntelligence._emailArchiveDir : null,
    getConfig: loadConfig,
    saveConfig,
    dataDir: typeof getPath === "function" ? getPath("data") : undefined,
    log: (m) => logger.debug("[Followup]", m),
  });
  global.__emailFollowupEngine = followupEngine;

  // ── Email Memory (m-mvf4iq6c P4 — per-contact/per-thread long-term) ────
  const { EmailMemory } = require("../email/email-memory");
  const emailMemory = new EmailMemory({
    // [2026-11-08 fix #925-4] Same string-property semantics as FollowupEngine above.
    getEmailArchiveDir: () =>
      emailIntelligence && emailIntelligence._emailArchiveDir ? emailIntelligence._emailArchiveDir : null,
    getConfig: loadConfig,
    dataDir: typeof getPath === "function" ? getPath("data") : undefined,
    log: (m) => logger.debug("[EmailMemory]", m),
  });
  global.__emailMemory = emailMemory;

  ipcMain.handle("email:memory-build", async (_, opts) => {
    try {
      return { success: true, ...(await emailMemory.buildIndex(opts || {})) };
    } catch (e) {
      return _fail("email:memory-build", e);
    }
  });
  ipcMain.handle("email:memory-summary", async (_, address) => {
    try {
      return { success: true, summary: emailMemory.summaryFor(address) };
    } catch (e) {
      return _fail("email:memory-summary", e);
    }
  });
  ipcMain.handle("email:memory-search", async (_, query, opts) => {
    try {
      return { success: true, hits: emailMemory.searchMemory(query, opts || {}) };
    } catch (e) {
      return _fail("email:memory-search", e);
    }
  });
  ipcMain.handle("email:memory-open-items", async (_, opts) => {
    try {
      return { success: true, items: emailMemory.openItems(opts || {}), stats: emailMemory.stats() };
    } catch (e) {
      return _fail("email:memory-open-items", e);
    }
  });

  // ===== Wave 4: Cleanup Engine (unsubscribe / bulk archive / snooze) =====
  const { CleanupEngine } = require("../email/cleanup-engine");
  const { EmailSemantic } = require("../email/email-semantic");
  const cleanupEngine = new CleanupEngine({
    logger: console,
    intelligence: emailIntelligence,
    accounts: accountManager || null,
    snoozeFile: dataDir ? require("path").join(dataDir, "system", "email-cleanup-snooze.json") : null,
  });
  global.__emailCleanupEngine = cleanupEngine;
  // NOTE: `__emailDigestEngine.cleanup = cleanupEngine` used to be assigned HERE, but the
  // digest engine is constructed later in this same function, so on every boot the global
  // was still undefined and the digest never saw the snooze list (Snooze was a dead feature).
  // The assignment now lives right after the digest engine is constructed (see below).

  // ── Wave 5: semantic search + VIP instant push ──────────────────────
  let emailSemantic = null;
  try {
    const embedder = require("../memory/local-embedder");
    emailSemantic = new EmailSemantic({ intelligence: emailIntelligence, log: console });
    emailSemantic.setEmbedder(embedder);
    const semCacheDir = require("path").join(dataDir || process.cwd(), "system", "email-semantic");
    emailSemantic.setCacheDir(semCacheDir);
    emailIntelligence.setSemanticSearchFn(async (q, o) => emailSemantic.search(q, o));
    if (global.__emailDigestEngine) {
      global.__emailDigestEngine.setVipWatcher(emailSemantic);
      global.__emailDigestEngine.setVipPush(
        deps.pushToChat ||
          ((txt) => {
            try {
              console.info(txt);
            } catch (_) {
              /* best-effort: console fallback for VIP push — non-fatal */
            }
          }),
      );
    }
    global.__emailSemantic = emailSemantic;
    console.info("[Email] Wave 5 semantic + VIP armed");
    // Improvement 1: boot prewarm — build semantic index in background so first search is instant
    try {
      setTimeout(() => {
        Promise.resolve(emailSemantic._ensureIndex ? emailSemantic._ensureIndex() : Promise.resolve(true))
          .then((ok) => console.info("[Email] semantic prewarm " + (ok ? "ready" : "skipped")))
          .catch((e) => console.warn("[Email] semantic prewarm (non-fatal): " + e.message));
      }, 15000); // 15s after boot — let critical init settle first
    } catch (_) {
      /* best-effort: prewarm scheduling guard — non-fatal, search falls back to cold index */
    }
  } catch (e) {
    console.error("[Email] Wave5 init: " + e.message);
  }

  ipcMain.handle("email:cleanup:scanUnsubscribes", (_e, opts) => {
    try {
      return cleanupEngine.scanUnsubscribes(opts || {});
    } catch (err) {
      return _fail("email:cleanup:scanUnsubscribes", err);
    }
  });
  ipcMain.handle("email:cleanup:executeUnsubscribe", (_e, opts) => {
    try {
      return cleanupEngine.executeUnsubscribe(opts || {});
    } catch (err) {
      return _fail("email:cleanup:executeUnsubscribe", err);
    }
  });
  ipcMain.handle("email:cleanup:planBulkArchive", (_e, opts) => {
    try {
      return cleanupEngine.planBulkArchive(opts || {});
    } catch (err) {
      return _fail("email:cleanup:planBulkArchive", err);
    }
  });
  ipcMain.handle("email:cleanup:executeBulkArchive", async (_e, opts) => {
    // approval gate: destructive-ish action requires explicit confirm flag
    const o = opts || {};
    if (!o.__confirmed)
      return { success: false, error: "Confirmation required — set __confirmed:true after user approval." };
    try {
      return await cleanupEngine.executeBulkArchive(o);
    } catch (err) {
      return _fail("email:cleanup:executeBulkArchive", err);
    }
  });
  ipcMain.handle("email:cleanup:snooze", (_e, opts) => {
    try {
      const o = opts || {};
      return cleanupEngine.snoozeEmail(o.id, o.until || new Date(Date.now() + (o.days || 7) * 86400000).toISOString(), {
        subject: o.subject,
        from: o.from,
      });
    } catch (err) {
      return _fail("email:cleanup:snooze", err);
    }
  });
  ipcMain.handle("email:cleanup:unSnooze", (_e, opts) => {
    try {
      return cleanupEngine.unSnoozeEmail((opts || {}).id);
    } catch (err) {
      return _fail("email:cleanup:unSnooze", err);
    }
  });
  ipcMain.handle("email:cleanup:listSnoozed", () => {
    try {
      return { success: true, snoozed: cleanupEngine.listSnoozed() };
    } catch (err) {
      return _fail("email:cleanup:listSnoozed", err);
    }
  });

  // ── Wave 5 IPC: semantic search + VIP ────────────────────────────────
  ipcMain.handle("email:search-semantic", async (_e, args = {}) => {
    try {
      if (!emailSemantic) return { success: false, error: "semantic not initialised" };
      const r = await emailSemantic.search(args.query || "", {
        limit: args.limit || 10,
        account: args.account || null,
      });
      if (r) return r;
      return { success: true, source: "keyword-fallback", emails: [], note: "semantic unavailable — use searchEmails" };
    } catch (e) {
      return _fail("email:search-semantic", e);
    }
  });
  ipcMain.handle("email:vip-add", async (_e, addr) => {
    try {
      const de = global.__emailDigestEngine;
      if (!de) return { success: false, error: "digest not ready" };
      const s = de.getSettings();
      const a = String(addr || "")
        .trim()
        .toLowerCase();
      if (!a) return { success: false, error: "address required" };
      if (!s.vipSenders.includes(a)) {
        s.vipSenders.push(a);
        de.saveSettings(s);
      }
      return { success: true, vipSenders: s.vipSenders };
    } catch (e) {
      return _fail("email:vip-add", e);
    }
  });
  ipcMain.handle("email:vip-remove", async (_e, addr) => {
    try {
      const de = global.__emailDigestEngine;
      if (!de) return { success: false, error: "digest not ready" };
      const s = de.getSettings();
      s.vipSenders = s.vipSenders.filter((x) => x !== String(addr || "").toLowerCase());
      de.saveSettings(s);
      return { success: true, vipSenders: s.vipSenders };
    } catch (e) {
      return _fail("email:vip-remove", e);
    }
  });
  ipcMain.handle("email:vip-list", async () => {
    try {
      const de = global.__emailDigestEngine;
      return { success: true, vipSenders: de ? de.getSettings().vipSenders : [] };
    } catch (e) {
      return _fail("email:vip-list", e);
    }
  });

  ipcMain.handle("email-followup-scan", async () => {
    try {
      return followupEngine.scanFollowups();
    } catch (e) {
      return _fail("email-followup-scan", e);
    }
  });
  ipcMain.handle("email-followup-done", (_, emailId) => {
    try {
      return followupEngine.markDone(emailId);
    } catch (e) {
      return _fail("email-followup-done", e);
    }
  });
  ipcMain.handle("email-followup-snooze", (_, emailId, days) => {
    try {
      return followupEngine.snooze(emailId, days || 7);
    } catch (e) {
      return _fail("email-followup-snooze", e);
    }
  });
  const digestEngine = new DigestEngine({
    emailIntelligence,
    loadConfig,
    saveConfig,
    followupEngine,
    logger: { info: console.log, warn: console.warn, error: console.error },
    // Connected accounts — lets the digest tell "no account connected" from
    // "mailbox checked and empty" (launch-backlog row 195).
    listAccounts: () => accountManager.listAccounts(),
  });

  ipcMain.handle("email-digest-get-settings", () => {
    try {
      return digestEngine.getSettings();
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle("email-digest-save-settings", (_, partial) => {
    try {
      return digestEngine.saveSettings(partial || {});
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle("email-digest-fire", async () => {
    _initAIAssistant();
    return digestEngine.fire();
  });

  // Broadcast digest to all renderer windows
  const _broadcastDigest = (text, payload) => {
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send("email-digest", { text, count: payload?.count, at: Date.now() });
      }
    } catch (_) {
      /* best-effort: broadcast to renderer windows — non-fatal, some may be destroyed */
    }
  };
  digestEngine.onDigest(_broadcastDigest);
  global.__emailDigestEngine = digestEngine;

  // [2026-11-08 fix C777] VIP instant-push wiring, second chance.
  // The Wave5 block above arms setVipWatcher/setVipPush only when
  // global.__emailDigestEngine already exists — but the digest engine is
  // constructed LATER in this same function, so on first boot that global was
  // always undefined and VIP push was never armed at all (dead feature).
  try {
    if (global.__emailSemantic) {
      digestEngine.setVipWatcher(global.__emailSemantic);
      digestEngine.setVipPush(deps.pushToChat || ((txt) => console.info(txt)));
      console.info("[Email] VIP push armed (post-digest construction)");
    }
  } catch (e) {
    console.warn("[Email] VIP wiring skipped:", e.message);
  }

  // Same second-chance pattern as C777 above, for the snooze filter: the cleanup
  // engine is constructed earlier than the digest engine, so it can only be
  // attached here. Without this `digestEngine.cleanup` stays undefined and
  // Snoozed emails keep reappearing in the digest.
  digestEngine.cleanup = cleanupEngine;

  // Arm the schedule (guarded — never breaks boot)
  try {
    digestEngine.start();
  } catch (e) {
    console.warn("[EmailDigest] failed to start:", e.message);
  }
};
