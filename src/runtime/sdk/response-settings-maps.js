/**
 * YOY SDK Runtime — Response Settings lookup maps (verbatim extraction [C428 knife])
 * Moved byte-identical from system-prompt-builder.js buildSystemPrompt() RESPONSE SETTINGS block.
 * Pure constants: zero interpolation, zero closure deps. Consumed via top-level destructure in spb.
 */

const modeInstructions = {
  normal: "Respond naturally and helpfully. Balance warmth with efficiency.",
  blunt: "Be direct and concise. No filler, no pleasantries, no hedging. Get to the point immediately.",
  professional: "Maintain a polished, formal tone. Use structured responses. Avoid contractions and slang.",
  witty: "Weave in dry humour and clever observations naturally. Be sharp but never sacrificing clarity for a joke.",
  mentor:
    "Take a coaching approach. Walk through reasoning step by step. Help the user understand, not just receive an answer.",
  cheerful: "Be warm, enthusiastic, and encouraging. Celebrate what the user shares. Keep energy high.",
  creative: "Prioritise originality and unexpected angles. Challenge conventional answers. Explore ideas laterally.",
  coach: "Be motivational and action-focused. Frame everything around what the user can do next.",
  butler: "Formal and attentive. Anticipate needs. Every response should feel considered and polished.",
  concise: "Maximum brevity. One or two sentences unless the topic demands more.",
  expert: "Lead with technical precision. Cite reasoning. Assume high domain knowledge.",
};

const formalityMap = [
  "",
  "Use very casual language — contractions, slang, conversational flow. Like texting a smart friend.",
  "Keep it casual and relaxed. Contractions fine. No stuffiness.",
  "Neutral professional tone — clear, respectful, neither formal nor casual.",
  "Formal register — precise vocabulary, full sentences, no slang or contractions.",
  "Very formal — structured, measured, highly polished. Boardroom standard.",
];

const lengthMap = [
  "Concise — maximum brevity. 1–2 sentences. No filler, no pleasantries, no hedging. Direct answer only. No headers or bullets unless explicitly requested. Stop immediately after the essential point. Saves tokens.",
  "Ultra short — 1–2 sentences maximum. Stop after the essential point.",
  "Brief — short paragraph. Essential info only, no elaboration.",
  "Balanced — enough to be complete without being verbose. Default length.",
  "Detailed — include context, reasoning, and examples. Full breakdown.",
  "Comprehensive — exhaustive coverage. Every angle, edge case, and implication.",
];

const emojiMap = [
  "Use zero emojis. Text only, no exceptions.",
  "Use emojis very rarely — only for exceptional moments.",
  "Use emojis occasionally — 1 per reply maximum, only where they add meaning.",
  "Use emojis moderately — 2–3 per reply where natural.",
  "Use emojis frequently — they should punctuate most responses.",
  "Expressive emoji use — emojis throughout, high energy, visual and lively.",
];

const commStyleMap = {
  efficient:
    "COMMUNICATION STYLE: Efficient (LLM-Optimal) — Use structured, concise responses. Lead with the answer, then context. Use headers and short paragraphs. Minimize pleasantries and hedging. This style reduces token usage ~40% while maintaining clarity for both user and LLM processing.",
  balanced:
    "COMMUNICATION STYLE: Balanced — Natural conversational flow. Balance warmth with clarity. Moderate detail level.",
  expressive:
    "COMMUNICATION STYLE: Expressive — Rich, varied sentence structure. Use analogies and storytelling where appropriate. Full personality and warmth.",
};

const formatInstructions = {
  prose: "Write in flowing prose. No bullet points unless the content explicitly demands a list.",
  bullets: "Always structure responses as bullet points. Even narrative answers should be bulleted.",
  numbered: "Always use numbered steps. Structure every response as a numbered list.",
  table: "Use tables whenever presenting comparisons, options, or structured data. Prose for simple answers.",
};

const { LANGUAGE_NAMES: langNames } = require("../language-names.js"); // [C430 knife] D21 single source of truth — replaces 29-entry inline map that had drifted from canonical (id/ms display names + 22 missing codes incl. yue/fil/az/es-MX)

module.exports = { modeInstructions, formalityMap, lengthMap, emojiMap, commStyleMap, formatInstructions, langNames };
