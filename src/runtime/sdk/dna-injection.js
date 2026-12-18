/**
 * YOY Intelligence Injection — think-depth DNA prompt assembly (§5 cluster).
 * [AME Cycle 299] Extracted verbatim from agent.js L1150-1196 (post-C298b
 * baseline 2b92dfbc). Self-contained: zero `this` deps (C237/C239 factory
 * precedent; require-path & singleton conventions per C298 emotional-tick).
 *
 * Inputs : { text, thinkDepth }
 * Returns: { dnaInjection, isSimpleMsg } — isSimpleMsg is still consumed
 *           downstream in agent.js (Research Mode gate + Stage-2 lane).
 *
 * depth=0 (Fast):      Clean baseline — no artificial restrictions
 * depth=1 (Think):     Enforced pre-task checklist + provider thinking budget
 * depth=2 (Deep Think): Interpretation frame + 1 auto verification pass (tool-checked)
 * depth=3 (Ultra):     Deep framing + 2 verification passes (verification + adversarial)
 */
const { buildVerificationPrompt } = require("../../chatroom/multi-angle-verifier");

function buildDnaInjection({ text, thinkDepth }) {
  // ── Message complexity gate — skip heavy verification for simple messages ──
  const _msgLen = (text || "").trim().length;
  const _isSimpleMsg =
    _msgLen < 50 ||
    /^(?:hi|hello|hey|thanks|ok|yes|no|sure|bye|test|ping|yo|sup)\b/i.test((text || "").trim()) ||
    /^(?:嗨|哈囉|你好|早晨|晚安|唔該|多謝|係|唔係|好|得|明白|收到|拜拜|测试)\s*[!.。！？？?]*$/i.test(
      (text || "").trim(),
    );

  let _dnaInjection = "";
  // Explicit Deep/Ultra selection overrides the simple-message gate (2026-12-05 P3).
  const _gateSimple = _isSimpleMsg && thinkDepth < 2;
  if (thinkDepth === 3 && !_gateSimple) {
    // 💎 ULTRA — Enforced verification (2 passes) + deep framing
    _dnaInjection =
      "\n[💎 ULTRA THINK ACTIVE — maximum depth reasoning engaged.\n" +
      "Address the user's REAL problem, not just surface symptoms.\n" +
      "Use all available tools to verify your work — syntax checks, tests, web searches.\n" +
      "Consider: What assumption, if wrong, invalidates your entire response?\n" +
      "Then give your response with maximum depth.]\n" +
      (buildVerificationPrompt(3, "general") || "");
  } else if (thinkDepth === 2 && !_gateSimple) {
    // 🔥 DEEP THINK — Interpretation frame + clarification + research nudge
    _dnaInjection =
      "\n[🔥 DEEP THINK ACTIVE — apply maximum depth and structured reasoning. " +
      "Open your response with one sentence stating your interpretation of the user's real goal (so they can correct it if wrong). " +
      "If the request is genuinely ambiguous in a way that changes the answer, FINISH ALL the work with best judgment first, then add ONE brief clarifying question at the very end — never stop early to wait for an answer. " +
      "If this involves research or fact-gathering, use the research_topic tool with depth='deep' for comprehensive results.]\n" +
      (buildVerificationPrompt(2, "general") || "");
  } else if (thinkDepth === 1) {
    // 🧠 THINK — Enforced pre-task checklist
    _dnaInjection =
      "\n[🧠 THINK MODE — Before answering: " +
      "1) What is the user's REAL goal? " +
      "2) What tools could verify your answer? " +
      "3) What is the #1 way your response could be wrong? " +
      "Address those, then respond.]\n" +
      (buildVerificationPrompt(1, "general") || "");
  } else if (thinkDepth === 0) {
    // REMOVED: "Simple request" injection — model decides based on context, no artificial restriction
    _dnaInjection = "";
  }

  return { dnaInjection: _dnaInjection, isSimpleMsg: _isSimpleMsg };
}

module.exports = { buildDnaInjection };
