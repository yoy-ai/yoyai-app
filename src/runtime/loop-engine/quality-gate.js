/**
 * YOY Quality Gate — Invisible Response Refinement
 *
 * After YAR.run() produces a response, this gate evaluates whether the response
 * actually achieves the user's objective. If not, it silently triggers a refinement.
 *
 * DESIGN PRINCIPLES:
 * 1. ZERO overhead for simple questions — heuristic pre-filter skips evaluation entirely
 *    for short answers, greetings, tool-only responses, etc.
 * 2. LLM-as-Judge for complex tasks — ~200 token evaluation call, 4 dimensions
 * 3. Max 3 refinement passes — diminishing returns after that
 * 4. User NEVER sees the gate — they just get better results
 */




const logger = require('../logger.js');
// ── Heuristic thresholds ─────────────────────────────────────────

const SIMPLE_MAX_LENGTH = 150;
const MIN_COMPLEX_LENGTH = 300;
const MAX_REFINE_PASSES = 3;

// ── Task complexity signals (from user message) ──────────────────

const COMPLEX_TASK_PATTERNS = [
  /\b(research|analy[sz]e|compare|review|audit|investigate|study)\b|研究|分析|比較|对比|審查|审查|審計|审计|調查|调查/i,
  /\b(write|create|build|design|draft|compose|generate)\b|撰寫|写作|寫篇|建立|創建|创建|整個|做個|設計|设计|起草|草擬|生成/i,
  /\b(plan|strategy|roadmap|blueprint|proposal)\b|計劃|计划|規劃|规划|策略|戰略|战略|路線圖|路线图|藍圖|蓝图|方案/i,
  /\b(fix|debug|solve|resolve|troubleshoot)\b|修復|修复|修好|修理|解決|解决|搞掂|搞定点|除錯|调试|排查/i,
  /\b(report|summary|document|presentation)\b|報告|报告|總結|总结|摘要|文件|文档|簡報|演示/i,
  /\b(step.by.step|how to|guide|tutorial)\b|逐步|一步步|點做|怎样|怎樣|如何|指南|教程/i,
  /\b(pros.and.cons|advantages|disadvantages|trade.offs)\b|好處壞處|利弊|優缺點|优缺点|优劣/i,
  /\b(checklist|requirements|criteria|specifications)\b|清單|清单|要求|準則|准则|規格|规格|需求/i,
  /\b(deep|thorough|comprehensive|detailed|in.depth)\b|深入|徹底|彻底|全面|詳細|详细|仔細/i,
];

const SIMPLE_RESPONSE_PATTERNS = [
  /^(?:hi|hey|hello|thanks|thank you|ok|okay|got it|sure|yes|no|nope|yep|cool|great|nice|awesome)\b/i,
  /^(?:嗨|哈囉|你好|早晨|午安|晚安|唔該|唔該晒|多謝|多謝晒|係|係呀|唔係|好|好的|得|得啦|搞掂|明白|收到|ok|OK)\s*[!.。！？？?]*$/i,
  /^\d{1,2}[:.]\d{2}/,
  /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|^(?:星期|禮拜)[一二三四五六日天]/i,
];

/**
 * Effective length — CJK-aware. A CJK char carries ~2.5× the information
 * density of a Latin char, so 8 CJK chars ≈ 20 Latin chars of intent.
 * Prevents the <20 length gate from silently demoting every CJK request
 * (including the user's Cantonese) to "simple — skip refinement".
 */
function effectiveLength(text) {
  if (!text) return 0;
  const cjk = (text.match(/[\u3400-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/g) || []).length;
  const rest = text.length - cjk;
  return rest + cjk * 2.5;
}

/**
 * Pre-triage — evaluate complexity from USER MESSAGE ONLY (before YAR runs).
 * Used to decide whether to stream normally or buffer for refinement.
 * Per-fix (Boss directive): CJK-aware effective length, zero behavior
 * change for English input.
 * Returns: 'simple' | 'complex'
 */
function preTriage(userMessage) {
  if (!userMessage || typeof userMessage !== "string") return "simple";
  const text = userMessage.trim();
  if (effectiveLength(text) < 20) return "simple";
  return COMPLEX_TASK_PATTERNS.some((p) => p.test(text)) ? "complex" : "simple";
}

/**
 * Post-triage — should we evaluate this response?
 * Returns: 'skip' | 'heuristic' | 'llm'
 */
function triage(userMessage, response) {
  if (!response || response.trim().length === 0) return "skip";
  if (SIMPLE_RESPONSE_PATTERNS.some((p) => p.test(userMessage.trim()))) return "skip";
  if (response.trim().length < SIMPLE_MAX_LENGTH) return "skip";
  if (/^(done|saved|created|file (saved|ready)|screenshot taken)/i.test(response.trim())) return "skip";

  const isComplexTask = COMPLEX_TASK_PATTERNS.some((p) => p.test(userMessage));
  if (isComplexTask && response.length >= MIN_COMPLEX_LENGTH) return "llm";
  return "heuristic";
}

/**
 * Heuristic quality check — fast, no LLM call.
 */
function heuristicCheck(userMessage, response) {
  const issues = [];
  const text = response.trim();

  const userKeywords = extractKeywords(userMessage);
  const keywordHits = userKeywords.filter((kw) => text.toLowerCase().includes(kw.toLowerCase())).length;
  if (userKeywords.length > 0 && keywordHits === 0) {
    issues.push({ dimension: "relevance", severity: "high", detail: "Response lacks keywords from user request" });
  }

  if (/how (do|to|can|should)/i.test(userMessage) && !/\d+\.|step|first|then|next|finally/i.test(text)) {
    issues.push({ dimension: "completeness", severity: "medium", detail: "How-to question lacks step structure" });
  }

  if (/\b(compare|vs|versus|difference|better|best)\b/i.test(userMessage)) {
    if (!/\b(pro|con|advantage|disadvantage|however|alternative|option|whereas)\b/i.test(text)) {
      issues.push({ dimension: "completeness", severity: "medium", detail: "Comparison lacks multiple perspectives" });
    }
  }

  const score = Math.max(0, 1 - issues.length * 0.2);
  return { score, passed: issues.filter((i) => i.severity === "high").length === 0, issues, method: "heuristic" };
}

/**
 * LLM-as-Judge quality evaluation.
 */
async function llmEvaluate(userMessage, response, context = {}) {
  const config = context.config;
  if (!config?.apiKeys?.length) {
    return heuristicCheck(userMessage, response);
  }

  const evalPrompt = `You are a quality evaluator. Score this AI response on a scale of 0.0 to 1.0.

USER ASKED: "${userMessage.slice(0, 500)}"

AI RESPONDED: "${response.slice(0, 2000)}"

Evaluate on 4 dimensions:
1. COMPLETENESS: Does it fully address what the user asked for?
2. ACCURACY: Are claims specific and grounded? (not vague/generic)
3. FORMAT: Is it well-structured and easy to follow?
4. ACTIONABILITY: Does the user know what to do next?

Respond in EXACTLY this format (no other text):
SCORE|<0.0-1.0>
PASSED|<true|false>
ISSUE|<dimension>|<severity>|<brief description>

If no issues, output only:
SCORE|1.0
PASSED|true`;

  try {
    const { generateText } = require("ai");
    const { selectInternalModel } = require("../sdk/providers");
    const model = selectInternalModel(config);
    const result = await generateText({ model, prompt: evalPrompt, maxOutputTokens: 200, temperature: 0 });
    return parseLlmEvaluation(result.text);
  } catch (e) {
    logger.debug("[QualityGate] LLM evaluation failed, using heuristic:", e.message);
    return heuristicCheck(userMessage, response);
  }
}

function parseLlmEvaluation(text) {
  const lines = text.trim().split("\n");
  let score = 1.0;
  let passed = true;
  const issues = [];

  for (const line of lines) {
    const [tag, ...rest] = line.split("|");
    const value = rest.join("|").trim();
    // D12-F001: keep a legitimate 0.0. `parseFloat(value) || 1.0` treated 0 (falsy)
    // as "missing" and inflated the WORST judge score to the BEST (1.0) — a false-pass.
    if (tag.trim() === "SCORE") {
      const n = parseFloat(value);
      // DEEP-129: clamp to the documented 0.0-1.0 range. A judge answering on a
      // 0-10 scale ("SCORE|8") previously recorded 8.0, which masked regressions
      // and poisoned the convergence tracker (it compares against a 0..1 scale).
      if (!Number.isNaN(n)) score = Math.min(1, Math.max(0, n));
    }
    else if (tag.trim() === "PASSED") passed = value.toLowerCase() === "true";
    else if (tag.trim() === "ISSUE") {
      const [dimension, severity, ...descParts] = rest;
      issues.push({
        dimension: (dimension || "unknown").trim(),
        severity: (severity || "medium").trim().toLowerCase(),
        detail: descParts.join("|").trim(),
      });
    }
  }
  return { score, passed, issues, method: "llm" };
}

function extractKeywords(text) {
  if (!text) return [];
  const stopWords = new Set(["the","a","an","is","are","was","were","be","been","have","has","do","does","will","would","can","could","should","to","of","in","for","on","with","at","by","from","and","or","but","if","then","when","where","why","how","all","any","more","most","some","no","not","only","so","than","too","very","just","also","me","my","we","our","you","your","it","its","this","that","these","those","what","which","who","i"]);
  const _tok = require("../sdk/multilingual-tokenizer.js");
  return _tok.extractWords(text.toLowerCase()).filter((w) => (w.length > 3 || /[⺀-鿿가-힯]/.test(w)) && !stopWords.has(w)).slice(0, 10);
}

function buildRefinementPrompt(userMessage, originalResponse, evaluation, passNum) {
  const issueList = evaluation.issues.map((i) => `- ${i.dimension.toUpperCase()} (${i.severity}): ${i.detail}`).join("\n");
  return `You previously answered a user's question but the response needs improvement. Enhance it based on the feedback below.

ORIGINAL USER MESSAGE:
${userMessage}

YOUR PREVIOUS RESPONSE:
${originalResponse.slice(0, 3000)}

QUALITY FEEDBACK (Refinement pass ${passNum} of ${MAX_REFINE_PASSES}):
Overall score: ${evaluation.score.toFixed(1)}/1.0
Issues found:
${issueList || "- Response was mostly fine but could be more specific"}

IMPROVE your response by:
1. Addressing EVERY issue listed above
2. Being more specific and actionable
3. Ensuring the user gets exactly what they asked for
4. Keeping the same tone and personality
5. Don't mention "refinement", "feedback", or "previous response" — just deliver the improved answer

Provide ONLY the improved response. No meta-commentary.`;
}

module.exports = {
  preTriage,
  parseLlmEvaluation,
  triage,
  heuristicCheck,
  llmEvaluate,
  buildRefinementPrompt,
  MAX_REFINE_PASSES,
 };
