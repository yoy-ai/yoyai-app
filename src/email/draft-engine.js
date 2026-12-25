/**
 * Draft Engine — YOY AI Assistant
 *
 * Generates email drafts using the LLM agent + voice profile.
 * Supports: reply drafting, new email drafting, and draft refinement.
 *
 * The execution function is wired by relay.js after YAR (Yet Another Relay)
 * starts — allowing the draft engine to call the LLM for content generation.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");

class DraftEngine {
  constructor() {
    this._executionFn = null;
    this._config = null;
    this._initialized = false;
  }

  init({ executionFn, config }) {
    if (executionFn) this._executionFn = executionFn;
    this._config = config;

    this._initialized = true;
    logger.debug(
      "[DraftEngine] ✅ Initialized" +
        (this._executionFn ? " (executionFn ready)" : " (executionFn pending — will be wired by relay)"),
    );
  }

  updateConfig(config) {
    this._config = config;
  }

  // ── Draft a Reply ───────────────────────────────────────────────────
  async draftReply(opts = {}) {
    this._ensureInit();

    // [2026-12-20 arg-mismatch fix] The email_draft_reply tool schema sends
    // { emailId, tone, additionalInstructions } while this engine reads
    // { originalEmail, context }. Accept BOTH shapes and resolve the id so the
    // email_assistant -> email_draft_reply path no longer dies with
    // "originalEmail is required."
    const {
      originalEmail: originalEmailIn,
      direction,
      context: contextIn,
      tone,
      emailId,
      additionalInstructions,
    } = opts;

    const originalEmail = originalEmailIn || this._resolveEmailById(emailId);
    const context = contextIn || additionalInstructions || "";

    if (!originalEmail) {
      return { success: false, error: "originalEmail or emailId is required." };
    }

    const styleInstructions = this._buildStyleInstructions(tone);
    const threadBlock = this._buildThreadBlock(originalEmail);

    const prompt = `You are YOY, an AI assistant helping the user draft an email reply.

**Email you are replying to:**
- From: ${originalEmail.from || "unknown"}
- Subject: ${originalEmail.subject || "(no subject)"}
- Date: ${originalEmail.date || "unknown"}
- Body:
${originalEmail.body || originalEmail.text || originalEmail.snippet || "(no content)"}

${threadBlock ? `**Earlier messages in this thread (oldest → newest):**\n${threadBlock}\n` : ""}${context ? `**Additional context from the user:**\n${context}\n` : ""}
${direction ? `**User's intended direction:** ${direction}\n` : ""}

**The user's writing style:**
Use a professional, clear, and warm tone.

${styleInstructions}

**Instructions:**
1. Write a reply that sounds exactly like the user wrote it.
2. Address the key points from the original email.
3. Keep it concise but complete.
4. Match the formality level of the original email.
5. Include an appropriate greeting and sign-off matching the user's style.

**IMPORTANT:** Return ONLY the email body text. No JSON, no markdown, no code blocks. Just the raw email text ready to send.`;

    return this._generateDraft({
      prompt,
      type: "reply",
      to: originalEmail.from || originalEmail.sender || "",
      subject: this._buildReplySubject(originalEmail.subject),
      inReplyTo: originalEmail.messageId || originalEmail.id,
      accountId: originalEmail.accountId || null,
      originalEmail,
    });
  }

  // ── Draft a New Email ───────────────────────────────────────────────
  async draftNew(opts = {}) {
    this._ensureInit();

    const { to, subject, purpose, context, tone, attachments } = opts;

    if (!to) {
      return { success: false, error: "'to' recipient is required." };
    }

    const styleInstructions = this._buildStyleInstructions(tone);

    const prompt = `You are YOY, an AI assistant helping the user write a new email.

**Recipient:** ${to}
**Subject:** ${subject || "(generate an appropriate subject)"}
**Purpose:** ${purpose || "general communication"}
${context ? `**Additional context:**\n${context}\n` : ""}
${attachments ? `**Attachments to mention:** ${attachments}\n` : ""}

**The user's writing style:**
Use a professional, clear, and warm tone.

${styleInstructions}

**Instructions:**
1. Write an email that sounds exactly like the user wrote it.
2. Be clear about the purpose.
3. Keep it concise but complete.
4. Include an appropriate greeting and sign-off matching the user's style.

**IMPORTANT:** Return ONLY the email body text. No JSON, no markdown, no code blocks. Just the raw email text ready to send.`;

    return this._generateDraft({
      prompt,
      type: "new",
      to,
      subject: subject || "",
      accountId: opts.accountId || null,
      originalEmail: null,
    });
  }

  // ── Refine an Existing Draft ────────────────────────────────────────
  async refineDraft(opts = {}) {
    this._ensureInit();

    // [2026-12-20 arg-mismatch fix] The email_refine_draft tool schema sends
    // { draftId, feedback } while this engine reads { currentBody, instruction }
    // and previously used draftId ONLY as a presence flag — the draft body was
    // never loaded, so the prompt went out as "(no current body)" with the
    // user's feedback silently dropped. Accept BOTH shapes and resolve the body.
    const {
      draftId,
      currentBody: currentBodyIn,
      currentDraft,
      body: bodyIn,
      instruction: instructionIn,
      instructions,
      tone,
      feedback,
    } = opts;

    const instruction = instructionIn || instructions || feedback || "";
    const currentBody = currentBodyIn || currentDraft || bodyIn || this._resolveDraftBody(draftId);

    if (!currentBody) {
      return { success: false, error: "currentBody or draftId is required." };
    }

    const styleInstructions = this._buildStyleInstructions(tone);

    const body = currentBody;

    const prompt = `You are YOY, an AI assistant helping refine an email draft.

**Current draft:**
${body}

**User's refinement instruction:** ${instruction || "Improve clarity and tone"}

**The user's writing style:**
Use a professional, clear, and warm tone.

${styleInstructions}

**Instructions:**
1. Apply the user's refinement instruction to the current draft.
2. Maintain the user's writing style.
3. Keep it concise but complete.
4. Don't lose any important information from the original draft.

**IMPORTANT:** Return ONLY the refined email body text. No JSON, no markdown, no code blocks. Just the raw email text ready to send.`;

    return this._generateDraft({
      prompt,
      type: "refinement",
      to: "",
      subject: "",
      originalEmail: null,
    });
  }

  // ── Internal ────────────────────────────────────────────────────────

  // ── Resolvers (2026-12-20 arg-mismatch fix) ──────────────────────────
  // The tool schema speaks emailId / draftId; the engine speaks objects/bodies.
  // These resolve the id to the real content using the modules that own it.

  _archiveDir() {
    try {
      const ei = global.emailIntelligence;
      if (ei && ei._emailArchiveDir) return ei._emailArchiveDir;
    } catch (e) {
      logger.debug("[DraftEngine] emailIntelligence archive dir unavailable:", e.message);
    }
    try {
      const cfg = this._config || {};
      if (cfg.emailArchiveDir) return cfg.emailArchiveDir;
    } catch (e) {
      logger.debug("[DraftEngine] config archive dir unavailable:", e.message);
    }
    return null;
  }

  // ── Thread context for reply drafts (G8) ───────────────────────────
  // A reply written from ONE email misses everything that came before it.
  // Pull the whole back-and-forth out of EmailMemory (RFC 5322 References
  // root, populated since #5358) so the draft is grounded in the real state
  // of the conversation instead of a single message.
  _buildThreadBlock(originalEmail) {
    try {
      const mem = typeof global !== "undefined" ? global.__emailMemory : null;
      if (!mem || typeof mem.threadMessages !== "function") return "";
      let key = originalEmail.threadKey || originalEmail.threadId || null;
      if (!key && typeof mem._threadKey === "function") key = mem._threadKey(originalEmail);
      if (!key) return "";
      const msgs = mem.threadMessages(key, { limit: 8, snippetChars: 400 }) || [];
      const selfId = String(originalEmail.messageId || originalEmail.id || "").toLowerCase();
      const others = msgs.filter((m) => String(m.messageId || "").toLowerCase() !== selfId);
      if (!others.length) return "";
      return others
        .map(
          (m, i) =>
            `${i + 1}. [${m.at || "?"}] ${m.from || "?"} → ${m.to || "?"}\n` +
            `   Subject: ${m.subject || "(no subject)"}\n` +
            `   ${String(m.snippet || "")
              .replace(/\s+/g, " ")
              .trim()}`,
        )
        .join("\n");
    } catch (e) {
      logger.debug("[DraftEngine] thread context skipped:", e.message);
      return "";
    }
  }

  _resolveEmailById(emailId) {
    if (!emailId) return null;
    const id = String(emailId);
    const dir = this._archiveDir();
    if (!dir || !fs.existsSync(dir)) return null;
    const stack = [dir];
    let scanned = 0;
    while (stack.length && scanned < 20000) {
      const cur = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const ent of entries) {
        if (++scanned > 20000) break;
        const p = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          stack.push(p);
          continue;
        }
        if (!ent.name.endsWith(".json")) continue;
        try {
          const em = JSON.parse(fs.readFileSync(p, "utf-8"));
          if (!em || typeof em !== "object") continue;
          if (em.id === id || em.messageId === id || ent.name === id) {
            // [per-account reply routing 2026-12-22] the archive is partitioned
            // email-archive/{accountId}/ — the file's own JSON carries no account
            // tag, so derive it from the path. Flat files = the legacy primary.
            if (em.accountId === undefined) {
              const rel = path.relative(dir, p).split(path.sep);
              if (rel.length > 1) em.accountId = rel[0];
            }
            return em;
          }
        } catch (e) {
          logger.debug("[DraftEngine] skipped malformed archive email:", e.message);
          continue;
        }
      }
    }
    return null;
  }

  _resolveDraftBody(draftId) {
    if (!draftId) return null;
    try {
      const gw = global.approvalGateway;
      if (gw && typeof gw.getDraftById === "function") {
        const d = gw.getDraftById(draftId);
        if (d) {
          const body = d.body || d.draftBody || d.content;
          if (body) return body;
        }
      }
    } catch (e) {
      logger.debug("[DraftEngine] approvalGateway draft lookup failed:", e.message);
    }
    return null;
  }

  _ensureInit() {
    if (!this._initialized) throw new Error("DraftEngine not initialized.");
  }

  _buildStyleInstructions(tone) {
    const instructions = {
      formal: "Use a formal, professional tone. Avoid contractions. Use complete sentences.",
      friendly: "Use a warm, friendly tone. Be personable but professional.",
      direct: "Be direct and concise. Get to the point quickly. Avoid filler.",
      diplomatic: "Be diplomatic and tactful. Choose words carefully. Be respectful of all perspectives.",
      urgent: "Convey urgency clearly but professionally. Be specific about deadlines.",
    };
    return instructions[tone] || "";
  }

  _buildReplySubject(originalSubject) {
    if (!originalSubject) return "Re: ";
    const subject = originalSubject.trim();
    if (subject.toLowerCase().startsWith("re:")) return subject;
    return "Re: " + subject;
  }

  async _generateDraft({ prompt, type, to, subject, inReplyTo, originalEmail, accountId }) {
    const draftId = "draft_" + crypto.randomBytes(8).toString("hex");

    // If we have an execution function (LLM agent), use it
    if (this._executionFn) {
      try {
        const result = await this._executionFn({
          prompt,
          maxTokens: 800,
          temperature: 0.7,
          systemPrompt:
            "You are an expert email ghostwriter. You write emails that sound natural and human. Never use clichés or overly corporate language. Write like a real person.",
        });

        const body = typeof result === "string" ? result : result?.text || result?.content || result?.message || "";

        if (!body || body.length < 10) {
          return { success: false, error: "LLM returned empty or too-short response.", draftId };
        }

        const draft = {
          id: draftId,
          type,
          to: to || "",
          subject: subject || "",
          body: body.trim(),
          inReplyTo: inReplyTo || null,
          accountId: accountId || originalEmail?.accountId || null,
          originalEmail: originalEmail
            ? {
                from: originalEmail.from,
                subject: originalEmail.subject,
                date: originalEmail.date,
              }
            : null,
          createdAt: new Date().toISOString(),
          status: "draft",
          source: "llm",
        };

        return { success: true, draft };
      } catch (e) {
        console.error("[DraftEngine] LLM execution error:", e);
        return { success: false, error: "LLM execution failed: " + e.message, draftId };
      }
    }

    // Fallback: return a template-based draft (no LLM)
    const templateDraft = this._templateFallback(type, to, subject, originalEmail);
    return {
      success: true,
      draft: {
        id: draftId,
        type,
        to: to || "",
        subject: subject || "",
        body: templateDraft,
        inReplyTo: inReplyTo || null,
        accountId: accountId || originalEmail?.accountId || null,
        originalEmail: originalEmail
          ? { from: originalEmail.from, subject: originalEmail.subject, date: originalEmail.date }
          : null,
        createdAt: new Date().toISOString(),
        status: "draft",
        source: "template",
      },
    };
  }

  _templateFallback(type, to, subject, originalEmail) {
    const greeting = "Hi";
    const signoff = "Best regards";

    const firstName = (to || "")
      .split("@")[0]
      .split(".")
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(" ");

    if (type === "reply") {
      return `${greeting} ${firstName},\n\nThank you for your email regarding "${originalEmail?.subject || subject}". I'll get back to you on this shortly.\n\n${signoff}`;
    }

    return `${greeting} ${firstName},\n\n[Your message here]\n\n${signoff}`;
  }
}

module.exports = new DraftEngine();
