const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults");
const {
  calculateBudget: acoCalculateBudget,
  resolveProfile: acoResolveProfile,
  estimateTokens: acoEstimateTokens,
  _weightedChars: acoWeightedChars,
} = require("./aco");
const logger = require("../logger.js");
const crypto = require("crypto");
const { writeFileAtomicSync } = require("../util/atomic-write");
const { buildZoneLedger, assertZoneLedger, tierForSeq, summarizeLedger } = require("./zone-ledger");
/**
 * graduated-summarizer.js — V2 Simple Message-Count Based Graduated Compression
 *
 * YOY's graduated memory architecture:
 * - Latest messages → Full text (rich detail)
 * - Older messages → Condensed (key points)
 * - Even older → Summarized (gist)
 * - Oldest → Topic Cards (just topic headers)
 *
 * ZONE BOUNDARIES (by message position from latest):
 *   Zone 1 (1-30):    FULL TEXT     — no processing, raw text
 *   Zone 2 (31-80):   CONDENSED     — single AI pass per message
 *   Zone 3 (81-150):  SUMMARY       — single AI pass per message
 *   Zone 4 (151+):    TOPIC CARD    — single AI pass per message
 *
 * ACO handles tail trimming to fit the budget — this file ONLY classifies
 * and compresses each message based on its position.
 *
 * Compression is driven by MESSAGE POSITION, not importance or proportions.
 * The AI pass is done by the local GenerativeService (single pass per message).
 */

const TIERS = {
  FULL: "full",
  CONDENSED: "condensed",
  SUMMARY: "summary",
  TOPIC: "topic",
};

// Default zone boundaries (fallback when no contextWindow provided)
const ZONE_BOUNDARIES = {
  FULL_LIMIT: 30, // Messages 1-30 → Full text
  CONDENSED_LIMIT: 80, // Messages 31-80 → Condensed
  SUMMARY_LIMIT: 150, // Messages 81-150 → Summary
  // Everything beyond 150 → Topic Card
};

// V3: Adaptive zone boundaries based on model context window and user profile.
// Instead of fixed 30/80/150, scales zones proportionally so larger models
// get more full-text history and smaller models compress sooner.
//
// Proportions: 25% Full | 25% Condensed | 35% Summary | 15% Topics
//
// [LaneB b16] ACO budget fallback visibility: counter + warn-once, fail-open unchanged.
const laneBAcoBudgetState = { fallbacks: 0, warned: false };

// [CTX-V3 W1-2] defect B: zone sizing used the GLOBAL mean (310 tok/msg) even
// when this pass's real messages average far more (heavy sessions measured
// ~6,200 tok/msg) — zones were then sized up to ~20x too generous in message
// COUNT, so detail survived long past the wire budget and then got trimmed in
// one cliff. Measure the REAL mean of THIS pass instead.
const MEASURED_TPM_MIN = 100;
const MEASURED_TPM_MAX = 50000;

function _resolveTokensPerMessage(measured) {
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
    return Math.min(Math.max(measured, MEASURED_TPM_MIN), MEASURED_TPM_MAX);
  }
  return TOKENS_PER_MESSAGE; // calibrated fallback (449 real messages, mean=310)
}

function measureTokensPerMessage(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  if (typeof acoWeightedChars !== "function" || typeof acoEstimateTokens !== "function") return null;
  let units = 0;
  for (const m of messages) {
    let c = m && (m.content !== undefined ? m.content : m.text);
    if (c === undefined || c === null) c = "";
    if (typeof c !== "string") {
      try {
        c = JSON.stringify(c);
      } catch (_e) {
        c = String(c);
      }
    }
    units += acoWeightedChars(c) + 40; // +40 = per-message envelope (same as trimToFitBudget)
  }
  const tokens = acoEstimateTokens(units);
  return tokens / messages.length;
}

function calculateAdaptiveZones(contextWindow, acoTier, measuredTokensPerMessage) {
  // [CTX-CAP v2.4 2026-12-03] Never keep a second percentage table here.
  // A duplicated map is exactly the drift [CTX-ALIGN 2026-11-09] removed:
  // zones would size themselves off stale numbers while ACO enforced new
  // ones, so detail got compressed away before the wire budget was reached.
  // Ask ACO (single source of truth). Safe literal only if the export is missing.
  const utilization =
    typeof acoResolveProfile === "function" ? acoResolveProfile(acoTier || "balanced").targetUtilization : 0.55;
  // [CTX-ALIGN 2026-11-09] REAL BUG, measured not guessed: this module sized
  // zones as (window x profile%) x 0.6 while ACO - the thing that actually
  // enforces the wire budget - grants (window x profile% x tierScale) - 23.5K.
  // On a 1M heavy session that is 357,000 vs ACO's 571,500: graduated thought
  // it only had 62% of the room ACO was willing to pay for, so it condensed and
  // summarised messages ~38% earlier than necessary and the detail was GONE
  // before ACO ever saw it. That is the "memory feels weak" symptom, and it is
  // pure information loss with no safety benefit (ACO trims the tail regardless).
  // Fix: ask ACO for the exact number. One source of truth, cannot drift again.
  let historyTokens;
  try {
    historyTokens = acoCalculateBudget(contextWindow || DEFAULT_CONTEXT_WINDOW, acoTier || "balanced");
  } catch (_e) {
    // Never let budget math throw a turn - fall back to the old conservative path.
    laneBAcoBudgetState.fallbacks += 1;
    if (!laneBAcoBudgetState.warned) {
      laneBAcoBudgetState.warned = true;
      logger.warn(
        "[GraduatedSummarizer] ACO budget calc failed - conservative 0.6 estimate applies: " +
          (_e && _e.message ? _e.message : String(_e)),
      );
    }
    historyTokens = (contextWindow || DEFAULT_CONTEXT_WINDOW) * utilization * 0.6;
  }
  // [V6 P0-4 2026-11-09] REAL MEASUREMENT, not a guess. 500 tok/msg was a
  // 1.5x overestimate. Measured across 449 real messages (Fay + Eric history):
  // p50=97, p90=810, mean=310 tokens. The overestimate sized every zone 1.5x
  // too small, so archive compressed earlier than the granted budget required.
  const tpm = _resolveTokensPerMessage(measuredTokensPerMessage);
  const estimatedMessages = Math.floor(historyTokens / tpm);
  // Proportional allocation with minimum bounds
  return {
    FULL_LIMIT: Math.max(10, Math.floor(estimatedMessages * 0.25)),
    CONDENSED_LIMIT: Math.max(20, Math.floor(estimatedMessages * 0.5)),
    SUMMARY_LIMIT: Math.max(40, Math.floor(estimatedMessages * 0.85)),
  };
}

// [C773 刀2] Tier-aware INPUT caps. Every tier used to get the same 3200-char
// window, but the ask is not the same size: a TOPIC card is 3-5 keywords
// (maxTokens 100) and a SUMMARY is 2-3 sentences (maxTokens 200) — neither can
// consume 3200 chars of evidence, while CONDENSED genuinely needs the long
// window to retain ~50% of the message, so it keeps the full cap.
// [C773 HONEST-MEASUREMENT] Two different populations, two different numbers:
//  - A single 246-msg window that happened to carry one 275K-char message
//    showed 43.9% (297,815 -> 167,123) — that is a long-tail outlier, NOT the
//    typical case, and must not be quoted as the expected saving.
//  - Sliding all 29 windows over HugoDay's full 3,506-message real history
//    (2026-11-08) gives OVERALL 5.6% (1,618,852 -> 1,528,177 provider chars),
//    median window 0.3%, best window 14.5%. Message lengths p50=183, p90=2472.
// So: the cap is a guaranteed small win that only bites the long tail — it is
// NOT a 44% saving. Same output contract either way. Head:tail stays ~2:1 so
// conclusions at the end of a message survive truncation (R08-F003).
const INPUT_CAP = {
  [TIERS.CONDENSED]: 3200,
  [TIERS.SUMMARY]: 2000,
  [TIERS.TOPIC]: 600,
};

// Compression ratios (token cost vs full text)
const COMPRESSION_RATIO = {
  [TIERS.FULL]: 1.0,
  [TIERS.CONDENSED]: 0.5, // ~50% of original
  [TIERS.SUMMARY]: 0.2, // ~20% of original
  [TIERS.TOPIC]: 0.08, // ~8% of original
};

// [V6 P0-4 2026-11-09] Measured mean tokens per message (449 real messages,
// Fay + Eric). Never re-derive this by guessing - re-measure if the mix changes.
const TOKENS_PER_MESSAGE = 310;

// AI prompts for each compression level
const COMPRESSION_PROMPTS = {
  [TIERS.CONDENSED]: `Condense this message to ~50% of its length. Keep ALL key facts, names, dates, numbers, and decisions. Remove filler, greetings, and repetition. Preserve the speaker's intent. Write the output in the SAME language as the input message — NEVER translate it. Output condensed text only — no labels, no meta-commentary.`,

  [TIERS.SUMMARY]: `Summarize this message in 2-3 sentences maximum. Keep ONLY the most important facts: names, dates, numbers, decisions, and outcomes. Drop all conversational filler. Write the output in the SAME language as the input message — NEVER translate it. Output summary only — no labels, no meta-commentary.`,

  [TIERS.TOPIC]: `Extract a single topic card from this message in this exact format: "[date] Speaker → topic1, topic2, topic3". Keep only the 3-5 most important keywords — keywords stay in the message's ORIGINAL language. If no clear topic, output: "[date] Speaker → brief phrase". Output topic card only — no labels, no meta-commentary.`,
};

// ── [V6 P0-3 TEXT-ONLY] ─────────────────────────────────
// Boss directive: summaries may ONLY contain text a human or the model actually
// said. A pasted image arrives as a data: URI or a long base64 run. If that
// reaches an AI compressor it is sent verbatim to the economy model and the
// garbage output is CACHED - every later turn then inherits it.
// The old guard lived only inside buildCompactedHistory, so the AI ingress
// could bypass it. This is the shared helper both paths now use.
function textOnly(s) {
  const str = typeof s === "string" ? s : "";
  if (!str) return "";
  return (
    str
      .replace(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=\\s]{80,}/gi, "[binary attachment omitted]")
      // Only treat a long run as binary when it actually looks like base64
      // (contains + or /). A 1500-char run of plain letters is prose or JSON.
      .replace(/[A-Za-z0-9+/]{1500,}={0,2}/g, (m) => (/[+/]/.test(m) ? "[binary attachment omitted]" : m))
  );
}

// ── [P0 Attachment Guard] ─────────────────────────────────────────────
// Extracts an attachment pointer card from a message so the LLM can
// re-read the original file even after heavy compression.
// Card shape: [FILE name | path <localPath> | size N | re-read read_file(path)]
function buildAttachmentCard(msg) {
  const atts = Array.isArray(msg?.attachments) ? msg.attachments : [];
  if (!atts.length) return "";
  const lines = atts.map((a) => {
    const nm = a.name || a.filename || "unknown";
    const rawUrl = typeof a.url === "string" ? a.url : "";
    const lp = a.localPath || a.path || (rawUrl.startsWith("file://") ? rawUrl.slice(7) : null);
    const sz = a.size || a.sizeBytes || 0;
    const card = lp
      ? `[FILE ${nm} | path ${lp} | size ${sz} | re-read read_file(${JSON.stringify(lp)})]`
      : `[FILE ${nm} | size ${sz} | no local path — use query_knowledge/read_document]`;
    return card;
  });
  return "\n" + lines.join("\n");
}

class GraduatedSummarizer {
  constructor() {
    this._generativeService = null;
    this._aiEnabled = false;
    this._compressionCache = new Map(); // Cache compressed results
    // [C773] REAL spend counters for the current processMessages() pass.
    // The ledger used to be fed "(all-history chars)/2.5" every turn — but only
    // the chars that actually went OUT to the provider are spend, and cache hits
    // cost nothing. Reset at the start of every pass (null = not measuring).
    this._realUsage = null;
  }

  /**
   * Wire in the GenerativeService singleton.
   * Called once during app bootstrap.
   */
  setGenerativeService(service) {
    this._generativeService = service;
    this._aiEnabled = !!service?.isReady;
    logger.debug(
      `[GraduatedSummarizer] AI compression: ${this._aiEnabled ? "ENABLED" : "DISABLED (full text passthrough)"}`,
    );
  }

  /** Check if AI is available and update flag */
  /**
   * [win-sync w1130a] Structured compaction call — single seam for compact-contract.js.
   * Same availability gate as the compression path, but no compression-cache interplay:
   * compaction results are cached by fold boundary inside compact-contract itself.
   * Returns null when AI is not available, so the caller fail-closes to the cliff.
   */
  async generateCompactionText(prompt, input, opts = {}) {
    if (!this._aiAvailable()) return null;
    return this._generativeService.generateText(prompt, input, { maxTokens: opts.maxTokens || 2400 });
  }

  _aiAvailable() {
    if (this._generativeService?.isReady) {
      this._aiEnabled = true;
      return true;
    }
    this._aiEnabled = false;
    return false;
  }

  /**
   * Classify a message's zone based on its position from the latest message.
   * @param {number} positionFromLatest - 1 = most recent, N = oldest
   * @returns {string} tier name
   */
  classify(positionFromLatest, zones) {
    const z = zones || ZONE_BOUNDARIES;
    if (positionFromLatest <= z.FULL_LIMIT) return TIERS.FULL;
    if (positionFromLatest <= z.CONDENSED_LIMIT) return TIERS.CONDENSED;
    if (positionFromLatest <= z.SUMMARY_LIMIT) return TIERS.SUMMARY;
    return TIERS.TOPIC;
  }

  /**
   * Get compression tier for a message count.
   * @param {number} count - number of messages
   * @returns {string} tier name
   */
  getTierForCount(count) {
    return this.classify(count);
  }

  /**
   * Compress a single message using AI or regex fallback.
   * @param {string} content - message text
   * @param {string} tier - compression tier
   * @param {object} msg - original message object (for metadata extraction)
   * @returns {Promise<string>} compressed content
   */
  async _compressMessage(content, tier, msg = {}) {
    if (!content || tier === TIERS.FULL) return content;
    // [V6 P0-3] Second ingress guard: strip binary BEFORE it reaches the
    // economy model or the cache (the cache key is derived from `content`
    // below, so sanitising first also keeps the key clean and stable).
    content = textOnly(content);

    // Check cache. Cache key must be collision-safe: length+head+tail alone let two
    // DIFFERENT messages share one compression result (R08-F004, wrong-facts
    // injection). A content hash collides only on identical content; sha256 since
    // sha1 is collision-broken. Key is in-memory only, never persisted.
    const contentHash = crypto.createHash("sha256").update(String(content)).digest("hex");
    const cacheKey = `${tier}:${content.length}:${content.slice(0, 80)}::${content.slice(-80)}:${contentHash}`;
    if (this._compressionCache.has(cacheKey)) {
      if (this._realUsage) this._realUsage.cacheHits++; // [C773] free — not spend
      return this._compressionCache.get(cacheKey);
    }

    // Try AI compression
    if (this._aiAvailable()) {
      try {
        const prompt = COMPRESSION_PROMPTS[tier];
        // [R08-F003] Cap input to avoid token waste, but preserve BOTH ends:
        // head 2000 + tail 1000 with an explicit truncation marker. Conclusions,
        // decisions and latest numbers usually live at the END of long messages —
        // silently dropping the tail loses exactly the facts summaries must keep.
        // [C773 刀2] Cap scales with what the tier is actually asked to produce.
        const cap = INPUT_CAP[tier] || 3200;
        const headChars = Math.round(cap * 0.66);
        const tailChars = cap - headChars;
        const input =
          content.length <= cap
            ? content
            : content.slice(0, headChars) + "\n[...middle truncated for compression...]\n" + content.slice(-tailChars);

        const result = await this._generativeService.generateText(prompt, input, {
          maxTokens: tier === TIERS.TOPIC ? 100 : tier === TIERS.SUMMARY ? 200 : 500,
          temperature: 0.1, // Low temperature for faithful compression
        });

        if (result && result.trim().length > 0) {
          const compressed = result.trim();
          // [C773] Count what the provider was ACTUALLY charged for: the capped
          // input we sent + the compressed text we got back. Nothing else.
          if (this._realUsage) {
            this._realUsage.llmCalls++;
            this._realUsage.llmInputChars += input.length;
            this._realUsage.llmOutputChars += compressed.length;
          }
          this._compressionCache.set(cacheKey, compressed);
          // Keep cache bounded
          if (this._compressionCache.size > 500) {
            const firstKey = this._compressionCache.keys().next().value;
            this._compressionCache.delete(firstKey);
          }
          return compressed;
        }
      } catch (err) {
        logger.debug(`[GraduatedSummarizer] AI compression failed (${tier}): ${err.message}`);
      }
    }

    // V2.4: Full text passthrough — no regex truncation.
    // Boss directive: regex destroys directives (negations, instructions).
    // Full text lets ACO handle budget by trimming OLDEST messages.
    // Never destroy text — more context is always better than corrupted context.
    return content;
  }

  /**
   * Main processing function — compresses chat history based on message position.
   *
   * @param {Object} params
   * @param {Array} params.messages - Chat history messages (oldest first)
   * @param {number} params.charBudget - Fallback char budget (legacy param, not used)
   * @param {number} [params.contextWindow] - Model context window (for logging only)
   * @param {string} [params.acoTier] - User context tier (for logging only)
   * @returns {Object} Processed messages array with zone info
   */
  async processMessages({
    messages = [],
    charBudget = 4000,
    contextWindow = null,
    acoTier = "balanced",
    systemPromptTokens = 0,
    otherContextTokens = 0,
  } = {}) {
    if (!messages.length) {
      return {
        messages: [],
        totalChars: 0,
        totalTokens: 0,
        zoneCounts: { full: 0, condensed: 0, summary: 0, topic: 0 },
        messageCount: 0,
        tier: "full",
      };
    }

    const total = messages.length;
    const zoneCounts = { full: 0, condensed: 0, summary: 0, topic: 0 };
    const processed = [];
    const compressedResults = new Map(); // index → { content, tier, originalLength, compressedLength }
    const _t0 = Date.now(); // [Token Audit V3 P1-2] compression cost observability (read-only)
    // [C773] Start a fresh real-spend tally for this pass.
    this._realUsage = {
      llmCalls: 0,
      llmInputChars: 0,
      llmOutputChars: 0,
      cacheHits: 0,
      model: (this._generativeService && (this._generativeService.model || this._generativeService._model)) || null,
    };

    // V3: Calculate adaptive zone boundaries based on model context window
    const measuredTokensPerMessage = measureTokensPerMessage(messages);
    const adaptiveZones = contextWindow
      ? calculateAdaptiveZones(contextWindow, acoTier, measuredTokensPerMessage)
      : ZONE_BOUNDARIES;
    logger.debug(
      `[GraduatedSummarizer V3] Zones (ctx=${Math.round((contextWindow || DEFAULT_CONTEXT_WINDOW) / 1000)}K, ${acoTier}): ` +
        `Full=1-${adaptiveZones.FULL_LIMIT}, Condensed=${adaptiveZones.FULL_LIMIT + 1}-${adaptiveZones.CONDENSED_LIMIT}, ` +
        `Summary=${adaptiveZones.CONDENSED_LIMIT + 1}-${adaptiveZones.SUMMARY_LIMIT}, Topic=${adaptiveZones.SUMMARY_LIMIT + 1}+`,
    );

    // [CTX-V3 W2-1] Zone Ledger — the partition CONTRACT (no gap, no duplicate).
    // Built from the SAME boundaries classify() uses, then asserted: if the zones
    // ever stop tiling 1..N exactly (a message dropped in the middle, a boundary
    // mis-computed) we log it loudly instead of silently losing history.
    let zoneLedger = null;
    try {
      zoneLedger = buildZoneLedger(total, adaptiveZones);
      assertZoneLedger(zoneLedger);
      this._lastZoneLedger = zoneLedger;
      logger.debug(`[GraduatedSummarizer V3] ${summarizeLedger(zoneLedger)}`);
    } catch (zoneErr) {
      // Fail loud, never fail the turn: the classifier still runs on the same
      // boundaries, so the user still gets an answer.
      logger.error(
        `[GraduatedSummarizer V3] ZONE LEDGER VIOLATION: ${zoneErr && zoneErr.message ? zoneErr.message : zoneErr}`,
      );
    }

    // ── SPEED: Classify all messages first (synchronous, zero cost) ─────────
    const classifications = [];
    for (let i = 0; i < total; i++) {
      const positionFromLatest = total - i;
      // [R08-F001] Pre-summarized messages (gs_summary written back by B4) must
      // NEVER be AI-compressed again — summary-of-summary progressively destroys
      // facts (R08 acceptance: 重複摘要後失真). Pass them through as FULL.
      //
      // [V6 P2 2026-11-09] Same rule now covers archive-projected messages.
      // Those arrive already shaped to a token budget by history-projection
      // (and archive-prime prepends them). Compressing them a second time in GS
      // is exactly the compress-of-compress Boss rejected: the tail of a long
      // conversation would be summarised, then summarised again, then folded.
      const isPreSummarized = !!(
        messages[i]?._gsSummary ||
        messages[i]?._fromArchive ||
        messages[i]?.type === "gs_summary" ||
        (typeof messages[i]?.content === "string" && messages[i].content.startsWith("[Graduated summary —"))
      );
      const tier = isPreSummarized ? TIERS.FULL : this.classify(positionFromLatest, adaptiveZones);
      zoneCounts[tier]++;
      const content = messages[i].content || messages[i].text || "";
      classifications.push({ index: i, tier, content, needsCompression: tier !== TIERS.FULL });
    }

    // ── SPEED: Batch compress non-FULL messages in parallel (chunks of 5) ──
    // Old code: sequential await per message = N × (API latency)
    // New code: parallel chunks of 5 = ceil(N/5) × (API latency)
    // For 50 messages: old = 50 sequential calls, new = 10 parallel batches
    const toCompress = classifications.filter((c) => c.needsCompression);
    const BATCH_SIZE = 5;

    for (let batchStart = 0; batchStart < toCompress.length; batchStart += BATCH_SIZE) {
      const batch = toCompress.slice(batchStart, batchStart + BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(async (c) => {
          const compressed = await this._compressMessage(c.content, c.tier, messages[c.index]);
          return { index: c.index, tier: c.tier, originalLength: c.content.length, compressed };
        }),
      );

      results.forEach((r, batchIdx) => {
        const c = batch[batchIdx];
        if (r.status === "fulfilled") {
          compressedResults.set(c.index, {
            content: r.value.compressed,
            tier: c.tier,
            originalLength: r.value.originalLength,
            compressedLength: r.value.compressed.length,
          });
        } else {
          // Compression failed — fall back to original content (safe)
          compressedResults.set(c.index, {
            content: c.content,
            tier: c.tier,
            originalLength: c.content.length,
            compressedLength: c.content.length,
          });
        }
      });
    }

    // ── Build processed array in original order ──
    for (let i = 0; i < total; i++) {
      const c = classifications[i];
      if (!c.needsCompression) {
        processed.push({ ...messages[i], content: c.content, _tier: TIERS.FULL });
      } else {
        const result = compressedResults.get(i);
        // [P0 Attachment Guard] Preserve attachment pointers through compression
        const attCard = buildAttachmentCard(messages[i]);
        processed.push({
          ...messages[i],
          content: attCard ? result.content + attCard : result.content,
          _tier: result.tier,
          _originalLength: result.originalLength,
          _compressedLength: result.compressedLength,
        });
      }
    }

    const totalChars = processed.reduce((sum, m) => sum + (m.content || "").length, 0);

    logger.debug(
      `[GraduatedSummarizer] Processed ${total} messages: ` +
        `Full=${zoneCounts.full}, Condensed=${zoneCounts.condensed}, ` +
        `Summary=${zoneCounts.summary}, Topic=${zoneCounts.topic}, ` +
        `Total=${totalChars.toLocaleString()} chars`,
    );

    // [Token Audit V3 P1-2] compression cost stats — read-only observability,
    // zero impact on 4-zone logic. estimateTokensBefore is pre-compression size.
    const _origChars = classifications.reduce((s, c) => s + (c.content || "").length, 0);
    const _stats = {
      durationMs: Date.now() - _t0,
      messagesIn: total,
      charsIn: _origChars,
      charsOut: totalChars,
      charsSaved: Math.max(0, _origChars - totalChars),
      compressRatio: _origChars > 0 ? +(totalChars / _origChars).toFixed(3) : 1,
      // [C773] What this pass really cost the provider (null = not measured).
      realUsage: this._realUsage,
    };
    logger.debug(
      `[GraduatedSummarizer] 💰 Compression stats: ${_stats.messagesIn} msgs, ` +
        `${_stats.charsIn.toLocaleString()} → ${_stats.charsOut.toLocaleString()} chars ` +
        `(saved ${_stats.charsSaved.toLocaleString()}, ratio ${_stats.compressRatio}) in ${_stats.durationMs}ms` +
        (_stats.realUsage
          ? ` | real LLM: ${_stats.realUsage.llmCalls} calls, ${_stats.realUsage.llmInputChars.toLocaleString()}→${_stats.realUsage.llmOutputChars.toLocaleString()} chars, ${_stats.realUsage.cacheHits} cache hits`
          : ""),
    );
    return {
      messages: processed,
      totalChars,
      totalTokens: Math.ceil(totalChars / 2.5),
      zoneCounts,
      messageCount: total,
      stats: _stats,
      tier:
        total > ZONE_BOUNDARIES.SUMMARY_LIMIT
          ? TIERS.TOPIC
          : total > ZONE_BOUNDARIES.CONDENSED_LIMIT
            ? TIERS.SUMMARY
            : total > ZONE_BOUNDARIES.FULL_LIMIT
              ? TIERS.CONDENSED
              : TIERS.FULL,
    };
  }

  /**
   * B4: Build a compacted history for disk write-back (pure — no I/O).
   * Folds every non-FULL (already-compressed) message into ONE summary message
   * and keeps the newest `keepRecent` FULL messages raw as the live tail.
   * This is what stops topics/<id>/history.json growing without bound.
   *
   * @param {Array} processed        - processMessages().messages (carries _tier)
   * @param {object} [opts]
   * @param {number} [opts.keepRecent=30] - newest FULL messages to keep raw
   * @param {string} [opts.topicId]  - topic id (stamped on the summary msg)
   * @returns {{compacted:Array, summaryMessage:(object|null), foldedCount:number, keptRecent:number}}
   */
  buildCompactedHistory(processed, { keepRecent = 30, topicId = "" } = {}) {
    const msgs = Array.isArray(processed) ? processed : [];
    const full = [];
    const older = [];
    for (const m of msgs) {
      if (m && m._tier === TIERS.FULL) full.push(m);
      else older.push(m);
    }
    const keepN = Math.max(0, keepRecent);
    const keptFull = full.slice(-keepN);
    const foldedFull = full.slice(0, Math.max(0, full.length - keepN));
    // Existing gs_summary records are immutable archive segments, not new source
    // material. Exclude them from the next fold to prevent summary-of-summary.
    // Their source references remain available through the persisted archive.
    const folded = [...foldedFull, ...older].filter(
      (m) => m?.type !== TIERS.SUMMARY && m?.type !== "gs_summary" && !m?._gsSummary,
    );
    if (folded.length === 0) {
      return {
        compacted: msgs.map((m) => this._stripTier(m)),
        summaryMessage: null,
        foldedCount: 0,
        keptRecent: full.length,
      };
    }
    // [TEXT-ONLY GUARD 2026-11-09] Boss directive: summaries must ONLY ever
    // contain text a human or model actually said. A pasted image arrives as a
    // data: URI or a long base64 run; folding that into the summary poisons the
    // chat history with megabytes of binary and destroys every later turn that
    // has to carry it. Strip binary blobs before they can enter the summary.
    const _sanitise = (s) =>
      String(s)
        .replace(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=\s]{80,}/gi, "[binary attachment omitted]")
        // Only treat a long run as binary when it actually looks like base64
        // (contains + or /). A 2000-char run of plain letters is prose/JSON, not
        // an image, and must never be destroyed.
        .replace(/[A-Za-z0-9+/]{1500,}={0,2}/g, (m) => (/[+/]/.test(m) ? "[binary attachment omitted]" : m));
    let summaryText = folded
      .map((m) => (typeof m.content === "string" ? m.content : typeof m.text === "string" ? m.text : ""))
      .filter(Boolean)
      .map(_sanitise)
      .join("\n");
    // [BOUNDED FOLD 2026-11-09] REAL DEFECT: every compaction appended the whole
    // previous summary back in, and because the result is tagged gs_summary it is
    // exempt from future compression -- so the one summary message grew forever
    // (old facts kept at FULL concatenated length, new facts squeezed out). Cap
    // it: keep the head (earliest context) and the tail (most recent facts) and
    // drop the middle with an explicit marker. The summary can never grow past
    // MAX_FOLDED_SUMMARY_CHARS again.
    const MAX_FOLDED_SUMMARY_CHARS = 24000; // ~9.6K tokens
    if (summaryText.length > MAX_FOLDED_SUMMARY_CHARS) {
      const _head = Math.round(MAX_FOLDED_SUMMARY_CHARS * 0.6);
      const _tail = MAX_FOLDED_SUMMARY_CHARS - _head;
      const _dropped = summaryText.length - MAX_FOLDED_SUMMARY_CHARS;
      summaryText =
        summaryText.slice(0, _head) +
        "\n[... " +
        _dropped +
        " chars of mid-history condensed away to keep the summary bounded ...]\n" +
        summaryText.slice(-_tail);
    }
    const firstTs = (folded.find((m) => m && m.timestamp) || {}).timestamp;
    const body = "[Graduated summary — " + folded.length + " earlier message(s) folded]\n" + summaryText;
    const summaryMessage = {
      role: "assistant",
      type: "gs_summary",
      text: body,
      content: body,
      timestamp: typeof firstTs === "number" ? firstTs : Date.now(),
      _gsSummary: true,
      _gsFoldedCount: folded.length,
      _gsLineage: {
        kind: "derived-summary",
        sourceCount: folded.length,
        sourceIds: folded.map((m) => m?.sourceId || m?.id || null).filter(Boolean),
        sourceHashes: folded.map((m) => m?.sourceHash || null).filter(Boolean),
        originalRefs: folded.map((m) => m?.originalRef || null).filter(Boolean),
      },
    };
    if (topicId) summaryMessage._gsTopic = topicId;
    // DURABLE COMPACTION (2026-09-25): record the newest timestamp folded into
    // the summary. Persisted as compactedThroughTs so later saves never
    // resurrect messages at/below this cutoff (see runtime/history-cap.js).
    let _foldCutoff = 0;
    for (const m of folded) {
      const _t =
        typeof m?.timestamp === "number"
          ? m.timestamp > 0
            ? m.timestamp
            : 0
          : typeof m?.timestamp === "string"
            ? Number.isNaN(Date.parse(m.timestamp))
              ? 0
              : Date.parse(m.timestamp)
            : 0;
      if (_t > _foldCutoff) _foldCutoff = _t;
    }
    return {
      compacted: [summaryMessage, ...keptFull.map((m) => this._stripTier(m))],
      summaryMessage,
      foldedCount: folded.length,
      keptRecent: keptFull.length,
      compactedThroughTs: _foldCutoff,
    };
  }

  /** Strip internal compression bookkeeping fields before persisting. */
  _stripTier(m) {
    if (!m || typeof m !== "object") return m;
    const out = { ...m };
    delete out._tier;
    delete out._originalLength;
    delete out._compressedLength;
    // Keep durable source identity/reference fields; only transient tier fields
    // are removed so DCI can reopen the original message when needed.
    return out;
  }

  /**
   * B4: Atomically persist a compacted history to disk.
   *  - Delegates the write to the shared atomic-write owner (unique temp + rename).
   *  - Rotates <file> -> .backup.1 -> .backup.2 -> .backup.3 before overwrite.
   *  - Guards: refuses empty/invalid input; refuses writes that do NOT shrink.
   * Never throws — returns a result object so callers can log + continue.
   *
   * @param {object} p
   * @param {string} p.historyFile   - absolute path to topics/<id>/history.json
   * @param {Array}  p.compacted     - messages to persist
   * @returns {{ok:boolean, reason:string, bytesBefore:number, bytesAfter:number, backups:number}}
   */
  writeBackHistory({ historyFile, compacted, compactedThroughTs = 0 } = {}) {
    const fs = require("fs");
    const path = require("path");
    try {
      if (!historyFile || !Array.isArray(compacted) || compacted.length === 0) {
        return { ok: false, reason: "empty-or-invalid-input", bytesBefore: 0, bytesAfter: 0, backups: 0 };
      }
      let bytesBefore = 0;
      let hadDisk = false;
      if (fs.existsSync(historyFile)) {
        hadDisk = true;
        bytesBefore = fs.statSync(historyFile).size;
      }
      const payload = {
        messages: compacted,
        savedAt: new Date().toISOString(),
        compacted: true,
        compactedThroughTs: Number(compactedThroughTs) || 0,
      };
      const out = JSON.stringify(payload, null, 2);
      // Never grow the file - a "compaction" that adds bytes is a bug.
      // [DEEP-163] Compare BYTES, not chars. out.length is UTF-16 code units
      // while bytesBefore is fs.statSync().size in bytes. For CJK content
      // chars < bytes, so a char-based guard would let the file GROW while
      // still reporting a successful compaction.
      const outBytes = Buffer.byteLength(out, "utf8");
      if (hadDisk && outBytes >= bytesBefore) {
        return { ok: false, reason: "no-reduction", bytesBefore, bytesAfter: outBytes, backups: 0 };
      }
      const dir = path.dirname(historyFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

      // Rotate backups: .backup.2->3, .backup.1->2, current->.backup.1
      let backups = 0;
      try {
        const base = path.basename(historyFile);
        const b1 = path.join(dir, base + ".backup.1");
        const b2 = path.join(dir, base + ".backup.2");
        const b3 = path.join(dir, base + ".backup.3");
        if (fs.existsSync(b2)) fs.copyFileSync(b2, b3);
        if (fs.existsSync(b1)) fs.copyFileSync(b1, b2);
        if (fs.existsSync(historyFile)) {
          fs.copyFileSync(historyFile, b1);
          backups = 3;
        }
      } catch (e) {
        // backup best-effort — never block the write, but leave a bounded trace
        logger.debug("[GraduatedSummarizer/B4] backup rotation skipped: " + (e && e.message ? e.message : String(e)));
      }

      writeFileAtomicSync(historyFile, out, "utf8");
      const bytesAfter = fs.statSync(historyFile).size;
      logger.info(
        "[GraduatedSummarizer/B4] write-back: " +
          bytesBefore +
          "->" +
          bytesAfter +
          " bytes, " +
          compacted.length +
          " msgs",
      );
      return { ok: true, reason: "compacted", bytesBefore, bytesAfter, backups };
    } catch (e) {
      return { ok: false, reason: "error:" + e.message, bytesBefore: 0, bytesAfter: 0, backups: 0 };
    }
  }

  /**
   * Quick estimate of total token cost after graduated compression.
   * Used by ACO for budget checks without running the full compression.
   * @param {number} messageCount - total messages in history
   * @param {number} avgTokensPerMessage - average tokens per message (default: 700)
   * @returns {number} estimated total tokens after compression
   */
  estimateCompressedTokens(messageCount, avgTokensPerMessage = 700) {
    let totalTokens = 0;

    // Zone 1: Full (1-30)
    const fullCount = Math.min(messageCount, ZONE_BOUNDARIES.FULL_LIMIT);
    totalTokens += fullCount * avgTokensPerMessage * COMPRESSION_RATIO[TIERS.FULL];

    if (messageCount <= ZONE_BOUNDARIES.FULL_LIMIT) return totalTokens;

    // Zone 2: Condensed (31-80)
    const condensedCount = Math.min(
      messageCount - ZONE_BOUNDARIES.FULL_LIMIT,
      ZONE_BOUNDARIES.CONDENSED_LIMIT - ZONE_BOUNDARIES.FULL_LIMIT,
    );
    totalTokens += condensedCount * avgTokensPerMessage * COMPRESSION_RATIO[TIERS.CONDENSED];

    if (messageCount <= ZONE_BOUNDARIES.CONDENSED_LIMIT) return totalTokens;

    // Zone 3: Summary (81-150)
    const summaryCount = Math.min(
      messageCount - ZONE_BOUNDARIES.CONDENSED_LIMIT,
      ZONE_BOUNDARIES.SUMMARY_LIMIT - ZONE_BOUNDARIES.CONDENSED_LIMIT,
    );
    totalTokens += summaryCount * avgTokensPerMessage * COMPRESSION_RATIO[TIERS.SUMMARY];

    if (messageCount <= ZONE_BOUNDARIES.SUMMARY_LIMIT) return totalTokens;

    // Zone 4: Topic Cards (151+)
    const topicCount = messageCount - ZONE_BOUNDARIES.SUMMARY_LIMIT;
    totalTokens += topicCount * avgTokensPerMessage * COMPRESSION_RATIO[TIERS.TOPIC];

    return totalTokens;
  }
}

// Singleton instance for shared use
const graduatedSummarizer = new GraduatedSummarizer();

// COMPRESSION alias for backwards compat
const COMPRESSION = COMPRESSION_RATIO;

module.exports = {
  GraduatedSummarizer,
  graduatedSummarizer,
  TIERS,
  COMPRESSION,
  __calculateAdaptiveZones: calculateAdaptiveZones,
  __measureTokensPerMessage: measureTokensPerMessage,
  __buildZoneLedger: buildZoneLedger,
  __assertZoneLedger: assertZoneLedger,
  __tierForSeq: tierForSeq,
  __laneBAcoBudgetState: () => ({ ...laneBAcoBudgetState }),
};
