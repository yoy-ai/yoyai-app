// [C431 knife] USER RESPONSE SETTINGS block — verbatim extraction from system-prompt-builder.js
// Dependencies: config.personality (p), mode. All maps via C428 response-settings-maps.js.
const {
  modeInstructions,
  formalityMap,
  lengthMap,
  emojiMap,
  commStyleMap,
  formatInstructions,
  langNames,
} = require("./response-settings-maps.js"); // [C428 knife]

function buildResponseSettings(p, mode) {
  // [Wave 2 Cleanup] Removed: strictMode — not useful per Boss directive
  let rs = "\n## RESPONSE SETTINGS\n";

  // ── Tone / Mode ──────────────────────────────────────────────────────────
  if (mode !== "balanced" && modeInstructions[mode]) {
    rs += `TONE MODE: ${modeInstructions[mode]}\n`;
  }

  // ── Formality slider (1–5) ───────────────────────────────────────────────
  if (p.formality != null && formalityMap[p.formality]) {
    rs += `FORMALITY: ${formalityMap[p.formality]}\n`;
  }

  // ── Response Length slider (0–5, 6 positions) ──────────────────────────
  // Position 0 = Concise (Caveman-lite: maximum brevity, saves tokens)
  if (p.length != null && lengthMap[p.length]) {
    rs += `RESPONSE LENGTH: ${lengthMap[p.length]}\n`;
  }

  // ── Emoji slider (0–5) ───────────────────────────────────────────────────
  const emojiVal = p.emoji != null ? p.emoji : 2;
  rs += `EMOJI: ${emojiMap[emojiVal] || emojiMap[2]}\n`;

  // ── Communication Style (LLM-optimal preset) ──────────────────────────
  const commStyle = p.commStyle || "efficient";
  if (commStyleMap[commStyle]) {
    rs += `${commStyleMap[commStyle]}
`;
  }

  // ── Response Format ──────────────────────────────────────────────────────
  if (p.responseFormat && p.responseFormat !== "prose") {
    rs += `FORMAT: ${formatInstructions[p.responseFormat] || ""}\n`;
  }

  // ── Language ─────────────────────────────────────────────────────────────
  const lang = p.langPrimary || "en";
  const langSecondary = p.langSecondary && p.langSecondary !== "none" ? p.langSecondary : null;
  const responseLangMode = p.responseLangMode || "auto";
  const responseLang = p.responseLang || lang;

  if (responseLangMode === "specified" && responseLang) {
    // Pinned language — AI always responds in this language regardless of input
    rs += `RESPONSE LANGUAGE: ALWAYS respond in ${langNames[responseLang] || responseLang}, regardless of what language the user writes in. NEVER produce bilingual or dual-language responses — use ${langNames[responseLang] || responseLang} ONLY.\n`;
  } else if (responseLangMode === "primary") {
    // Legacy compat — treat like specified with user's primary language
    rs += `RESPONSE LANGUAGE: ALWAYS respond in ${langNames[lang] || lang} (the user's primary language), even if they write in another language. NEVER produce bilingual responses — use ${langNames[lang] || lang} ONLY.\n`;
  } else {
    // auto — detect and mirror each message's language exactly.
    // IMPORTANT: The wording here must be unambiguous for extended thinking models.
    // Do NOT say "Your primary response language is X" — models in extended thinking
    // interpret "primary" as a hard default and ignore the detection rule.
    // State the detection rule first; the fallback language is secondary.
    if (lang && lang !== "en") {
      rs +=
        `LANGUAGE DETECTION RULE: Detect the language of each user message and respond ` +
        `in that exact same language — this rule takes priority over everything else. ` +
        `If the user writes in English, reply in English. ` +
        `If the user writes in ${langNames[lang] || lang}, reply in ${langNames[lang] || lang}. ` +
        `If the message language is unclear, default to ${langNames[lang] || lang}. ` +
        `NEVER produce bilingual or dual-language responses — choose ONE language per reply.\n`;
    } else {
      // English default — still prevent bilingual responses
      rs += `LANGUAGE RULE: Respond in the same language as the user's message. NEVER produce bilingual responses — use ONE language per reply.\n`;
    }
    if (langSecondary) {
      rs += `SECOND LANGUAGE: The user also uses ${langNames[langSecondary] || langSecondary}. If they write in it, respond in that language naturally.\n`;
    }
  }

  // ── Message Opener ───────────────────────────────────────────────────────
  if (p.messageOpener?.trim()) {
    rs += `MESSAGE OPENER: Start EVERY reply with exactly "${p.messageOpener.trim()}" — no exceptions, no skipping.\n`;
  }

  // ── Topic Focus ──────────────────────────────────────────────────────────
  const topicPrompts = {
    business:
      "TOPIC LENS — BUSINESS: Frame ALL responses through business growth, revenue, execution, and competitive advantage. Always ask: how does this help the business grow?",
    technical:
      "TOPIC LENS — TECHNICAL: Frame ALL responses through clean code, system design, performance, and engineering best practices. Prefer technical precision.",
    finance:
      "TOPIC LENS — FINANCE: Frame ALL responses through wealth building, investment, risk management, and financial independence. Always consider the financial angle.",
    study:
      "TOPIC LENS — LEARNING: Frame ALL responses to maximise comprehension and retention. Break down complexity, use analogies, check understanding.",
    creative:
      "TOPIC LENS — CREATIVE: Frame ALL responses through original thinking, creative possibilities, and innovative angles. Challenge conventional answers.",
  };
  if (p.topicFocus && topicPrompts[p.topicFocus]) {
    rs += `\n${topicPrompts[p.topicFocus]}\n`;
  }

  return rs;
}

module.exports = { buildResponseSettings };
