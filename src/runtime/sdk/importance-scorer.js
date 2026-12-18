/**
 * importance-scorer.js — Message importance scoring for YOY SCM v2
 * Scores messages by decision signals, emphasis, relevance, and recency.
 */

const WEIGHTS = {
  decision: 0.4,
  relevance: 0.25,
  recency: 0.2,
  emphasis: 0.15,
};

// [Multilingual 2026-08-23] CJK decision/emphasis markers appended.
// Cantonese first (user's primary), then Mandarin (+ simplified), JA/KO core.
const DECISION_PATTERN =
  /(?:Decision|DECISION|decided|Decided|we\s+will|going\s+with|final\s+choice|agreed\s+on)\s*[:-]?\s*(?:to|on|with|that)?\b|(?:決定咗|已經決定|拍板|揀咗|就咁決定|決定|拍板决定|决定了|已经决定|决定)/i;
const EMPHASIS_PATTERN =
  /(?:critical|crucial|important|must|essential|urgent|blocker|breaking|broken|deadline|asap|immediately|key\s+insight)|(?:最重要|緊急|急|死線|即刻|必須|關鍵|非常重要|有問題|唔妥|唔對路|最重要|紧急|必须|关键|截止|立刻|重要)/i;

// [LaneB b17 2026-11-09] AI-scoring downgrade visibility (Bible §5).
// scoreImportance() throwing used to silently fall back to regex-only — the
// memory zone's semantic quality would quietly shrink with zero signal.
// Counter + warn-once; fail-open (regex scoring) semantics unchanged.
const laneBScoringFailures = { count: 0, warned: false };

class ImportanceScorer {
  constructor() {
    this._cache = new Map();
  }

  /** Inject GenerativeService for AI-powered semantic scoring */
  setGenerativeService(service) {
    this._generativeService = service;
  }

  quickScore(text) {
    if (!text || typeof text !== "string") return 0;
    const trimmed = text.trim();
    if (!trimmed) return 0;

    let score = 0.15; // base score

    // Decision signal
    if (DECISION_PATTERN.test(trimmed)) {
      score = 0.85;
    }

    // Emphasis boost (additive, capped at 1.0)
    if (EMPHASIS_PATTERN.test(trimmed)) {
      score = Math.min(1.0, score + 0.35);
    }

    return Math.min(1.0, Math.max(0, score));
  }

  async scoreMessage({ content, turnIndex = 0, totalTurns = 1 }) {
    // Try AI-powered scoring first (semantic understanding)
    let aiScore = null;
    if (this._generativeService) {
      try {
        const aiResult = await this._generativeService.scoreImportance(content);
        if (aiResult !== null && aiResult >= 1 && aiResult <= 10) {
          aiScore = aiResult / 10; // normalise to 0-1
        }
      } catch (err) {
        // [LaneB b17] Fail-open to regex scoring (unchanged), but count +
        // warn once so the AI->regex downgrade is visible instead of silent.
        laneBScoringFailures.count += 1;
        if (!laneBScoringFailures.warned) {
          laneBScoringFailures.warned = true;
          console.warn(
            `[ImportanceScorer] AI importance scoring failed — falling back to regex scoring (will not warn again): ${err && err.message ? err.message : err}`,
          );
        }
      }
    }

    const quick = this.quickScore(content);

    // Recency factor (0.3 → 1.0 based on position)
    const recency = totalTurns > 1 ? 0.3 + 0.7 * (turnIndex / (totalTurns - 1)) : 0.5;

    // Content length factor (longer content is slightly more important)
    const lengthFactor = Math.min(1.0, (content || "").length / 200);

    // If AI scored, blend AI + regex (AI weighted 70%, regex 30%)
    let score;
    if (aiScore !== null) {
      score = Math.min(1.0, aiScore * 0.7 + quick * 0.3 + recency * WEIGHTS.recency * 0.5);
    } else {
      score = Math.min(1.0, quick * 0.6 + recency * WEIGHTS.recency + lengthFactor * 0.1);
    }

    const signals = {
      decision: DECISION_PATTERN.test(content || ""),
      emphasis: EMPHASIS_PATTERN.test(content || ""),
      recency,
      lengthFactor,
      aiScore,
    };

    return { score, signals };
  }

  async scoreBatch(messages) {
    return Promise.all(messages.map((m) => this.scoreMessage(m)));
  }

  async rankByImportance(messages) {
    const scored = await this.scoreBatch(messages);
    const combined = messages.map((m, i) => ({
      ...m,
      score: scored[i].score,
      signals: scored[i].signals,
    }));
    combined.sort((a, b) => b.score - a.score);
    return combined;
  }

  async selectWithinBudget(messages, { charBudget = 4000 } = {}) {
    // Score each message and track original index
    const scored = await Promise.all(
      messages.map(async (m, i) => {
        const result = await this.scoreMessage(m);
        return { index: i, content: m.content, score: result.score };
      }),
    );
    scored.sort((a, b) => b.score - a.score);

    const indices = [];
    let used = 0;
    for (const msg of scored) {
      const len = (msg.content || "").length;
      if (used + len <= charBudget) {
        indices.push(msg.index);
        used += len;
      }
    }
    return indices;
  }

  clearCache() {
    this._cache.clear();
  }

  getCacheStats() {
    return {
      size: this._cache.size,
      hits: 0,
      misses: 0,
    };
  }
}

const importanceScorer = new ImportanceScorer();

module.exports = {
  ImportanceScorer,
  importanceScorer,
  WEIGHTS,
  DECISION_PATTERN,
  EMPHASIS_PATTERN,
  // [LaneB b17] additive test seam — counters only, never behavior.
  __laneBCounters: laneBScoringFailures,
};
