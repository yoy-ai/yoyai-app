/**
 * complexity-scorer.js — heuristic task-complexity scorer for YOY smart routing.
 *
 * Ported from LiteLLM's ComplexityRouter weights (Apache-2.0, BerriAI/litellm
 * litellm/router_strategy/complexity_router/config.py) and re-implemented as a
 * pure function: regex + length only, ZERO network calls, sub-millisecond.
 *
 * The problem it solves: SmartRouter (smart-router.js) ranks keys purely from the
 * user's priorityList and never looks at WHAT was asked — so a "hi" and a
 * "refactor this module" cost the same model. This scorer turns the message into
 * a 0..1 difficulty score and a tier, which the router can then match against the
 * model registry's capabilities/advice instead of guessing.
 *
 * Weights (same shape as LiteLLM's config.py):
 *   codePresence 0.30 · reasoningMarkers 0.25 · technicalTerms 0.25
 *   tokenCount 0.10 · simpleIndicators −0.05 · multiStepPatterns 0.03
 *   questionComplexity 0.02
 * Tier boundaries: 0.15 / 0.35 / 0.60  →  SIMPLE / MEDIUM / COMPLEX / REASONING
 *
 * [2026-12-23] YOY users write Cantonese, so every marker list carries Chinese
 * equivalents — an English-only scorer would score 「幫我分析呢個架構嘅問題」 as SIMPLE
 * (no Latin keywords) and route the hardest prompts to the cheapest model.
 *
 * [2026-12-23] Two blind spots measured on real prompts and closed here:
 *   · "write a python script to parse the csv and dedupe" scored 0.004 (SIMPLE) because
 *     CODE_RE only matches literal code syntax — a plain-English coding ASK looked like
 *     chit-chat. CODING_REQUEST_RE (verb + artefact / language name) now counts as code.
 *   · "prove this is undecidable, step by step" scored 0.253 (MEDIUM) — one reasoning
 *     marker can never lift a prompt past the 0.35 boundary, so two or more DISTINCT
 *     reasoning markers now escalate MEDIUM → COMPLEX.
 */

const WEIGHTS = {
  codePresence: 0.3,
  reasoningMarkers: 0.25,
  technicalTerms: 0.25,
  tokenCount: 0.1,
  simpleIndicators: -0.05,
  multiStepPatterns: 0.03,
  questionComplexity: 0.02,
};

const TIER_BOUNDS = [0.15, 0.35, 0.6];
const TIERS = ["SIMPLE", "MEDIUM", "COMPLEX", "REASONING"];

// Signals saturate at 1 — a dimension is a presence vote, not a count.
const CODE_RE =
  /```|\bfunction\b|\bclass\b|\bimport\b|\bexport\b|\breturn\b|\basync\b|\bawait\b|\bdef\b|\bSELECT\b|\bINSERT\b|\bCREATE TABLE\b|\bconst\b\s+\w+\s*=|\b=>\b|\bif\s*\(|\bfor\s*\(/;
// [2026-12-23] Natural-language coding ASKS (no code syntax in the sentence yet).
const CODING_REQUEST_RE =
  // [2026-12-24] /i — an English sentence starts with a capital ("Write a Python script …"),
  // and without the flag the ASK scorer never saw it: 0.005 SIMPLE vs 0.305 MEDIUM lowercased.
  /\b(write|create|build|implement|make|generate|fix|refactor|optimi[sz]e|debug|add)\b[^.?!\n]{0,40}\b(script|function|program|code|class|module|component|query|regex|regexp|api|endpoint|cli|parser|tests?|app|website|page|html|css|sql|bash|shell|cron|migration|worker|handler)\b|\b(?:in|using|with)\s+(?:python|javascript|typescript|node|react|java|go|rust|ruby|php|sql|bash|powershell|swift|kotlin)\b|寫(?:個|一個|返)?(?:程式|程序|function|函數|script|code)|幫我(?:寫|做)(?:個|一個)|實現/i;
const REASONING_RE =
  /\bstep by step\b|\bthink (through|carefully)\b|\breason(ing)?\b|\bprove\b|\banaly[sz]e\b|\bcompare\b|\bevaluate\b|\btrade-?offs?\b|\bwhy\b|\bexplain\b|\bjustify\b|\bderive\b|\bdebug\b|\broot cause\b|\barchitect|\bdesign\b|點解|分析|比較|評估|證明|解釋|設計|架構|推理|拆解/;
// Distinct reasoning markers only ("why … why" is one signal).
const REASONING_GLOBAL_RE = new RegExp(REASONING_RE.source, "gi");
const TECHNICAL_RE =
  // [2026-12-24] /i — users write API / SQL / JWT / CORS in caps; without the flag every one
  // of those technical terms scored 0.
  /\bapi\b|\balgorithm\b|\bdatabase\b|\bschema\b|\bdocker\b|\bkubernetes\b|\bencrypt(ion|ed)?\b|\bregex\b|\blatency\b|\bthroughput\b|\bneural\b|\bembedding\b|\bvector\b|\bsql\b|\bjwt\b|\boauth\b|\bcors\b|\bssl\b|\btls\b|\bwebhook\b|\bcompiler\b|\bparser\b|\bmutex\b|\brace condition\b|\bdeadlock\b|\bmigration\b|\bcache\b|\bshard\b|\breplica\b|\bendpoint\b|\bdeploy\b|\bundecidable\b|\bnp-?complete\b|\bcomplexity\b|資料庫|演算法|架構|接口|部署|快取|伺服器|密碼|加密|複雜度|不可判定/i;
const SIMPLE_RE =
  /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|sure|yo|good (morning|night))\b|\b(what time|what'?s the date|weather)\b|^你好|多謝|唔該|早晨|好呀|冇問題/i;
const MULTI_STEP_RE =
  /\b(first|then|after that|next|finally|step \d)\b.*\b(then|next|finally)\b|首先.*(然後|再)|步驟|第[一二三四五]步/;

/**
 * Rough token estimate — CJK chars ≈ 1 token each, Latin words ≈ 1.3.
 * Only used for a saturation curve, so precision is not required.
 */
function estimateTokens(text) {
  const cjk = (text.match(/[\u3400-\u9FFF]/g) || []).length;
  const latin = text.replace(/[\u3400-\u9FFF]/g, " ").trim();
  const words = latin ? latin.split(/\s+/).length : 0;
  return Math.round(cjk + words * 1.3);
}

/** Count DISTINCT reasoning markers (deduped, case-insensitive). */
function countReasoningMarkers(text) {
  const hits = text.match(REASONING_GLOBAL_RE);
  if (!hits) return 0;
  return new Set(hits.map((h) => h.toLowerCase())).size;
}

/** Coerce whatever arrived into a trimmed string (never throws). */
function asText(input) {
  if (typeof input === "string") return input.trim();
  if (Array.isArray(input)) {
    // message parts: [{type:"text", text:"…"}] or plain strings
    return input
      .map((p) => (typeof p === "string" ? p : p && typeof p.text === "string" ? p.text : ""))
      .join(" ")
      .trim();
  }
  if (input && typeof input === "object" && typeof input.text === "string") return input.text.trim();
  return "";
}

/**
 * Score one user message.
 * @param {string|Array|Object} input — raw message text (or message parts)
 * @returns {{score:number, tier:string, signals:Object, tokens:number}}
 */
function scoreComplexity(input) {
  const text = asText(input);
  if (!text) return { score: 0, tier: "SIMPLE", signals: {}, tokens: 0 };

  const tokens = estimateTokens(text);
  const questions = (text.match(/[?？]/g) || []).length;
  const reasoningHits = countReasoningMarkers(text);

  const signals = {
    codePresence: CODE_RE.test(text) || CODING_REQUEST_RE.test(text) ? 1 : 0,
    reasoningMarkers: reasoningHits > 0 ? 1 : 0,
    technicalTerms: TECHNICAL_RE.test(text) ? 1 : 0,
    tokenCount: Math.min(1, tokens / 400),
    simpleIndicators: SIMPLE_RE.test(text) ? 1 : 0,
    multiStepPatterns: MULTI_STEP_RE.test(text) ? 1 : 0,
    questionComplexity: Math.min(1, questions / 3),
  };

  let raw = 0;
  for (const [dim, w] of Object.entries(WEIGHTS)) raw += w * signals[dim];
  const score = Math.max(0, Math.min(1, Math.round(raw * 1000) / 1000));

  // [2026-12-23] Two DIFFERENT reasoning markers is an ask for reasoning, not a passing
  // "why": a MEDIUM score there still routed to a non-reasoning model. Escalate to COMPLEX
  // so the router can pick a reasoner. (Single-marker prompts keep their score.)
  let tier = tierOf(score);
  if (tier === "MEDIUM" && reasoningHits >= 2) tier = "COMPLEX";

  return { score, tier, signals, tokens };
}

/** Map a 0..1 score onto the four tiers (boundaries 0.15 / 0.35 / 0.60). */
function tierOf(score) {
  if (score < TIER_BOUNDS[0]) return TIERS[0];
  if (score < TIER_BOUNDS[1]) return TIERS[1];
  if (score < TIER_BOUNDS[2]) return TIERS[2];
  return TIERS[3];
}

/**
 * What a tier DEMANDS of a model — the contract the router matches against the
 * registry (capabilities.reasoning / .coding, costTier, contextWindow).
 * Kept here so the vocabulary has one owner.
 *
 * [2026-12-23] `signals` is optional: a coding ASK ("write a python script …") needs a
 * coding-capable model even when its score only lands on MEDIUM.
 */
function requirementsFor(tier, signals) {
  const req = (() => {
    switch (tier) {
      case "REASONING":
        return { reasoning: true, coding: false, prefer: "strongest" };
      case "COMPLEX":
        return { reasoning: true, coding: false, prefer: "capable" };
      case "MEDIUM":
        return { reasoning: false, coding: false, prefer: "balanced" };
      default:
        return { reasoning: false, coding: false, prefer: "cheapest" };
    }
  })();
  if (signals && signals.codePresence === 1) req.coding = true;
  return req;
}

module.exports = {
  scoreComplexity,
  tierOf,
  requirementsFor,
  estimateTokens,
  countReasoningMarkers,
  WEIGHTS,
  TIER_BOUNDS,
  TIERS,
};
