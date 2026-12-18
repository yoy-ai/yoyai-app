/**
 * Voice Learning Module — YOY AI Assistant
 * 
 * Analyses the user's sent emails to learn their writing style,
 * tone, vocabulary, and formatting preferences. Produces a voice
 * profile that the draft engine uses to write emails that sound
 * like the user.
 * 
 * No LLM required — uses pattern analysis and statistical methods.
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const logger = require('../runtime/logger.js');
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

class VoiceLearning {
  constructor() {
    this._dataDir = null;
    this._config = null;
    this._profile = null;
    this._initialized = false;
  }

  init({ dataDir, config }) {
    this._dataDir = dataDir;
    this._config = config;
    // [Fix 2026-08-24] Always reset before load — a previous dataDir's profile
    // used to survive re-init, leaking stale voice data into the new profile dir.
    this._profile = null;

    // Load existing profile if available
    const profilePath = getPath("voiceProfile", dataDir);
    if (fs.existsSync(profilePath)) {
      try {
        this._profile = JSON.parse(fs.readFileSync(profilePath, "utf-8"));
        logger.debug("[VoiceLearning] ✅ Loaded existing voice profile");
      } catch (_) {
        this._profile = null;
      }
    }

    this._initialized = true;
    logger.debug("[VoiceLearning] ✅ Initialized");
  }

  updateConfig(config) {
    this._config = config;
  }

  // ── Learn Voice from Sent Emails ────────────────────────────────────
  async learnVoice(opts = {}) {
    this._ensureInit();
    const { maxSamples = 100 } = opts;

    try {
      const sentEmails = this._fetchSentEmails(maxSamples);
      if (sentEmails.length < 3) {
        return {
          success: false,
          message: "Not enough sent emails to learn voice (minimum 3). Send more emails first.",
        };
      }

      const profile = this._analyseEmails(sentEmails);
      this._profile = profile;

      // Save profile to disk
      const profilePath = getPath("voiceProfile", this._dataDir);
      writeFileAtomicSync(profilePath, JSON.stringify(profile, null, 2)); /* atomic [b77/b109/b77-vl port 2026-11-01] */

      logger.debug(`[VoiceLearning] ✅ Learned voice from ${sentEmails.length} emails`);
      return {
        success: true,
        sampleCount: sentEmails.length,
        profile,
      };
    } catch (e) {
      console.error("[VoiceLearning] learnVoice error:", e);
      return { success: false, message: e.message };
    }
  }

  // ── Get Current Profile ─────────────────────────────────────────────
  getProfile() {
    return this._profile;
  }

  // ── Get Style Prompt for LLM ────────────────────────────────────────
  // Returns a concise prompt fragment that tells the LLM how to write
  getStylePrompt() {
    if (!this._profile) return "";

    const p = this._profile;
    const parts = [];

    // Tone
    if (p.tone?.primary) {
      parts.push(`Tone: ${p.tone.primary}${p.tone.secondary ? " with " + p.tone.secondary + " undertones" : ""}.`);
    }

    // Formality
    if (p.formality) {
      parts.push(`Formality: ${p.formality.level} (${p.formality.score}/10).`);
    }

    // Greeting style
    if (p.greetings?.preferred?.length > 0) {
      parts.push(`Use greetings like: ${p.greetings.preferred.slice(0, 3).join(", ")}.`);
    }

    // Sign-off style
    if (p.signoffs?.preferred?.length > 0) {
      parts.push(`Use sign-offs like: ${p.signoffs.preferred.slice(0, 3).join(", ")}.`);
    }

    // Sentence length
    if (p.sentenceStats) {
      const avg = p.sentenceStats.avgWordsPerSentence;
      if (avg < 12) parts.push("Use short, punchy sentences.");
      else if (avg > 20) parts.push("Use longer, more elaborate sentences.");
      else parts.push("Use medium-length sentences.");
    }

    // Vocabulary
    if (p.vocabulary?.favouriteWords?.length > 0) {
      parts.push(`Frequently uses: ${p.vocabulary.favouriteWords.slice(0, 10).join(", ")}.`);
    }

    // Emoji usage
    if (p.emoji?.usage === "frequent") {
      parts.push("Uses emojis frequently and naturally.");
    } else if (p.emoji?.usage === "occasional") {
      parts.push("Uses emojis occasionally.");
    } else {
      parts.push("Rarely uses emojis — keep it text-focused.");
    }

    // Paragraph style
    if (p.paragraphStyle === "short") {
      parts.push("Uses short paragraphs (1-2 sentences).");
    } else if (p.paragraphStyle === "medium") {
      parts.push("Uses medium paragraphs.");
    } else if (p.paragraphStyle === "long") {
      parts.push("Writes longer paragraphs.");
    }

    return parts.join(" ");
  }

  // ── Internal ────────────────────────────────────────────────────────

  _ensureInit() {
    if (!this._initialized) throw new Error("VoiceLearning not initialized.");
  }

  _fetchSentEmails(maxSamples) {
    const emailStoreDir = getPath("emailStore", this._dataDir);
    if (!fs.existsSync(emailStoreDir)) return [];

    const userEmail = (this._config?.integrations?.email?.email || this._config?.connectors?.email?.email || "").toLowerCase();
    const files = fs.readdirSync(emailStoreDir).filter(f => f.endsWith(".json"));
    const sent = [];

    for (const file of files) {
      if (sent.length >= maxSamples) break;
      try {
        const content = fs.readFileSync(path.join(emailStoreDir, file), "utf-8");
        const email = JSON.parse(content);
        const from = (email.from || "").toLowerCase();

        // Identify sent emails: from the user's own address, or in a "sent" folder
        // [Fix 2026-10-18] An empty userEmail made `from.includes("")` true for
        // EVERY email, so with no configured address the learner silently trained
        // on inbound stranger mail and returned success. Require a real address.
        const fromMatchesUser = userEmail.length > 0 && from.includes(userEmail);
        const isSentFolder = email.folder === "sent" || email.label === "SENT";
        if (fromMatchesUser || isSentFolder) {
          sent.push(email);
        }
      } catch (_) { /* skip */ }
    }

    return sent;
  }

  _analyseEmails(emails) {
    const bodies = emails.map(e => e.body || e.text || "").filter(b => b.length > 10);
    const subjects = emails.map(e => e.subject || "").filter(s => s.length > 0);

    // Tone analysis
    const tone = this._analyseTone(bodies);

    // Formality score (1-10)
    const formality = this._analyseFormality(bodies);

    // Greeting patterns
    const greetings = this._extractGreetings(bodies);

    // Sign-off patterns
    const signoffs = this._extractSignoffs(bodies);

    // Sentence statistics
    const sentenceStats = this._analyseSentences(bodies);

    // Vocabulary
    const vocabulary = this._analyseVocabulary(bodies);

    // Emoji usage
    const emoji = this._analyseEmoji(bodies);

    // Paragraph style
    const paragraphStyle = this._analyseParagraphs(bodies);

    // Average email length
    const avgLength = bodies.length > 0
      ? Math.round(bodies.reduce((sum, b) => sum + b.length, 0) / bodies.length)
      : 0;

    return {
      learnedAt: new Date().toISOString(),
      sampleCount: emails.length,
      tone,
      formality,
      greetings,
      signoffs,
      sentenceStats,
      vocabulary,
      emoji,
      paragraphStyle,
      avgEmailLength: avgLength,
      subjectPatterns: {
        avgLength: subjects.length > 0 ? Math.round(subjects.reduce((s, sub) => s + sub.length, 0) / subjects.length) : 0,
        // SECURITY NOTE (T2-BC wave-27): fixed single-codepoint class, NO quantifier —
        // backtracking is structurally impossible, so .test() is one O(n) pass that
        // short-circuits on the first emoji. Measured 8192..131072 ratio 1.0-1.5, flat
        // 0.0002ms @128k. Input = mailbox subject metadata, not attacker-shaped.
        // eslint-disable-next-line security/detect-unsafe-regex
        usesEmoji: subjects.some(s => /[\u{1F600}-\u{1F64F}]/u.test(s)),
        capitalisation: subjects.every(s => s === s.toUpperCase()) ? "ALL_CAPS" : "normal",
      },
    };
  }

  _analyseTone(bodies) {
    const friendly = ["thanks", "appreciate", "great", "awesome", "love", "happy", "pleasure", "cheers", "warmly"];
    const formal = ["sincerely", "regards", "respectfully", "pursuant", "hereby", "accordingly", "furthermore"];
    const direct = ["please", "need", "asap", "urgent", "right away", "immediately", "deadline"];
    const casual = ["hey", "hi", "no worries", "sounds good", "lMK", "btw", "fyi", "lol", "haha"];

    const allText = bodies.join(" ").toLowerCase();
    let friendlyScore = 0, formalScore = 0, directScore = 0, casualScore = 0;

    friendly.forEach(w => { if (allText.includes(w)) friendlyScore++; });
    formal.forEach(w => { if (allText.includes(w)) formalScore++; });
    direct.forEach(w => { if (allText.includes(w)) directScore++; });
    casual.forEach(w => { if (allText.includes(w)) casualScore++; });

    const scores = { friendly: friendlyScore, formal: formalScore, direct: directScore, casual: casualScore };
    const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);

    return {
      primary: sorted[0][0],
      secondary: sorted[1][1] > 0 ? sorted[1][0] : null,
      scores,
    };
  }

  _analyseFormality(bodies) {
    const allText = bodies.join(" ");
    let score = 5; // baseline

    // Contractions → less formal
    const contractions = (allText.match(/\b\w+'\w+/g) || []).length;
    if (contractions > bodies.length * 2) score -= 1;

    // Slang → less formal
    const slang = ["gonna", "wanna", "gotta", "dunno", "kinda", "sorta"];
    const slangCount = slang.filter(s => allText.toLowerCase().includes(s)).length;
    if (slangCount > 2) score -= 1;

    // Complex words → more formal
    const complexWords = (allText.match(/\b\w{10,}\b/g) || []).length;
    if (complexWords > bodies.length * 3) score += 1;

    // Professional sign-offs → more formal
    const proSignoffs = ["best regards", "kind regards", "sincerely", "respectfully"];
    const hasProSignoff = proSignoffs.some(s => allText.toLowerCase().includes(s));
    if (hasProSignoff) score += 1;

    return { level: score >= 7 ? "formal" : score >= 4 ? "semi-formal" : "casual", score: Math.max(1, Math.min(10, score)) };
  }

  _extractGreetings(bodies) {
    const patterns = [
      /^(hi|hey|hello|dear|g'day|good morning|good afternoon|good evening)\s+[a-z,]+/gim,
      /^(hi|hey|hello|dear|g'day|good morning|good afternoon|good evening)[,\s]/gim,
    ];
    const found = [];
    for (const body of bodies) {
      for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(body)) !== null) {
          found.push(match[0].trim().replace(/[,:]/g, ""));
        }
      }
    }

    // Count frequency
    const counts = {};
    found.forEach(g => { counts[g.toLowerCase()] = (counts[g.toLowerCase()] || 0) + 1; });
    const preferred = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(e => e[0]);

    return { preferred: preferred.slice(0, 5), total: found.length };
  }

  _extractSignoffs(bodies) {
    const patterns = [
      /(?:thanks|cheers|regards|best|sincerely|warmly|yours truly|take care|talk soon|catch you later|see you|laters)[,.!?\s]*$/gim,
    ];
    const found = [];
    for (const body of bodies) {
      for (const pattern of patterns) {
        let match;
        while ((match = pattern.exec(body)) !== null) {
          found.push(match[0].trim().replace(/[,.!?]+$/, ""));
        }
      }
    }

    const counts = {};
    found.forEach(s => { counts[s.toLowerCase()] = (counts[s.toLowerCase()] || 0) + 1; });
    const preferred = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(e => e[0]);

    return { preferred: preferred.slice(0, 5), total: found.length };
  }

  _analyseSentences(bodies) {
    const allText = bodies.join(". ");
    const sentences = allText.split(/[.!?]+/).filter(s => s.trim().length > 0);
    const wordCounts = sentences.map(s => s.trim().split(/\s+/).length);

    const avg = wordCounts.length > 0
      ? Math.round(wordCounts.reduce((a, b) => a + b, 0) / wordCounts.length)
      : 0;
    const max = Math.max(...wordCounts, 0);
    const min = Math.min(...wordCounts, 0);

    return { avgWordsPerSentence: avg, maxWords: max, minWords: min, totalSentences: sentences.length };
  }

  _analyseVocabulary(bodies) {
    const allText = bodies.join(" ").toLowerCase();
    const words = allText.split(/\s+/).filter(w => w.length > 3);

    const counts = {};
    words.forEach(w => {
      const clean = w.replace(/[^a-z]/g, "");
      if (clean.length > 3) counts[clean] = (counts[clean] || 0) + 1;
    });

    // Stop words to exclude
    const stopWords = new Set(["that", "this", "with", "have", "will", "been", "they", "from", "would", "their", "which", "about", "there", "could", "other", "should", "some", "than", "into", "also", "just", "very", "when", "what", "your", "know", "really", "going", "think", "something", "going", "thing", "things"]);

    const sorted = Object.entries(counts)
      .filter(([w]) => !stopWords.has(w))
      .sort((a, b) => b[1] - a[1]);

    return {
      uniqueWords: Object.keys(counts).length,
      favouriteWords: sorted.slice(0, 15).map(([w]) => w),
      topWordCounts: sorted.slice(0, 5).map(([w, c]) => ({ word: w, count: c })),
    };
  }

  _analyseEmoji(bodies) {
    // SECURITY NOTE (T2-BC wave-27): pure character class under /gu, NO quantifier —
    // a global char-class scan is single-pass with O(1) work per character, so there is
    // no ambiguity to backtrack over. Measured 8192..131072 doubling ratio flat 1.0,
    // 0.0002ms @128k. Input = email bodies already length-capped on the IMAP path.
    // eslint-disable-next-line security/detect-unsafe-regex
    const emojiRegex = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
    const allText = bodies.join(" ");
    const emojis = allText.match(emojiRegex) || [];

    let usage = "rare";
    if (emojis.length > bodies.length * 2) usage = "frequent";
    else if (emojis.length > bodies.length * 0.3) usage = "occasional";

    const counts = {};
    emojis.forEach(e => { counts[e] = (counts[e] || 0) + 1; });
    const topEmojis = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([e]) => e);

    return { usage, totalEmojis: emojis.length, topEmojis };
  }

  _analyseParagraphs(bodies) {
    const paragraphLengths = bodies.flatMap(body => {
      const paragraphs = body.split(/\n\s*\n/).filter(p => p.trim().length > 0);
      return paragraphs.map(p => p.trim().split(/\s+/).length);
    });

    if (paragraphLengths.length === 0) return "medium";

    const avg = paragraphLengths.reduce((a, b) => a + b, 0) / paragraphLengths.length;
    if (avg < 30) return "short";
    if (avg < 60) return "medium";
    return "long";
  }
}

module.exports = new VoiceLearning();
