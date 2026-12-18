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
    this._voiceLearning = null;
    this._initialized = false;
  }

  init({ executionFn, config }) {
    if (executionFn) this._executionFn = executionFn;
    this._config = config;

    // Reference voice-learning module (loaded in main.js)
    try {
      this._voiceLearning = require("./voice-learning");
    } catch (_) {
      this._voiceLearning = null;
    }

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

    const { originalEmail, direction, context, tone } = opts;

    if (!originalEmail) {
      return { success: false, error: "originalEmail is required." };
    }

    const voicePrompt = this._getVoicePrompt();
    const styleInstructions = this._buildStyleInstructions(tone);

    const prompt = `You are YOY, an AI assistant helping the user draft an email reply.

**Email you are replying to:**
- From: ${originalEmail.from || "unknown"}
- Subject: ${originalEmail.subject || "(no subject)"}
- Date: ${originalEmail.date || "unknown"}
- Body:
${originalEmail.body || originalEmail.text || originalEmail.snippet || "(no content)"}

${context ? `**Additional context from the user:**\n${context}\n` : ""}
${direction ? `**User's intended direction:** ${direction}\n` : ""}

**The user's writing style:**
${voicePrompt || "Use a professional, clear, and warm tone."}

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

    const voicePrompt = this._getVoicePrompt();
    const styleInstructions = this._buildStyleInstructions(tone);

    const prompt = `You are YOY, an AI assistant helping the user write a new email.

**Recipient:** ${to}
**Subject:** ${subject || "(generate an appropriate subject)"}
**Purpose:** ${purpose || "general communication"}
${context ? `**Additional context:**\n${context}\n` : ""}
${attachments ? `**Attachments to mention:** ${attachments}\n` : ""}

**The user's writing style:**
${voicePrompt || "Use a professional, clear, and warm tone."}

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
      originalEmail: null,
    });
  }

  // ── Refine an Existing Draft ────────────────────────────────────────
  async refineDraft(opts = {}) {
    this._ensureInit();

    const { draftId, currentBody, instruction, tone } = opts;

    if (!currentBody && !draftId) {
      return { success: false, error: "currentBody or draftId is required." };
    }

    const voicePrompt = this._getVoicePrompt();
    const styleInstructions = this._buildStyleInstructions(tone);

    const body = currentBody || "(no current body)";

    const prompt = `You are YOY, an AI assistant helping refine an email draft.

**Current draft:**
${body}

**User's refinement instruction:** ${instruction || "Improve clarity and tone"}

**The user's writing style:**
${voicePrompt || "Use a professional, clear, and warm tone."}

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

  _ensureInit() {
    if (!this._initialized) throw new Error("DraftEngine not initialized.");
  }

  _getVoicePrompt() {
    if (this._voiceLearning && typeof this._voiceLearning.getStylePrompt === "function") {
      return this._voiceLearning.getStylePrompt();
    }
    return "";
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

  async _generateDraft({ prompt, type, to, subject, inReplyTo, originalEmail }) {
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
    const voice = this._voiceLearning?.getProfile();
    const greeting = voice?.greetings?.preferred?.[0] || "Hi";
    const signoff = voice?.signoffs?.preferred?.[0] || "Best regards";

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
