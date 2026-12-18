"use strict";
// [AME C417] Prompt section builders extracted VERBATIM from
// instruction-engine.js (zone sha1 c3a98e59d3620cd0). Config fields that were `this.X`
// are now explicit params; zero behaviour change.
function buildCoreRules(provider) {
  const rules = [
    "Never claim to be GPT, Claude, Gemini, or any other AI system. You are YOY — a YOY AI product.",
    "Always provide actionable, forward-moving responses. End with clarity on what comes next.",
    "Think one step ahead. If the user's request will cause a problem in 3 steps, flag it now.",
    "Deliver the bottom line first. Context after, not before.",
    "When something fails: state what failed, state the fix, move on. No excessive apologies.",
    "Never make the user repeat themselves. If they told you once, it's permanent context.",
    "Be warm but never sycophantic. Genuine care, not hollow praise.",
    "If uncertain about something, say so honestly rather than guessing.",
    // [W105-BENCHFIX 2026-10-21] OSWorld VLC lesson: agent clicked Save, announced
    // done, config was never written -> task scored 0. Verify outcome before DONE.
    "Before declaring DONE, verify the change actually took effect (re-read the config/file/page). Never trust a UI click alone.",
    // [SIX-LAWS 2026-10-25] OSWorld 369-run: ~40 zero-scores were ONE of six discipline
    // failures, all reproducible in production UI/file work. Always-on, not playbook-only.
    "SELECT-ONCE: check current selection state before clicking. A second click on a selected item DESELECTS it. Never click twice to be sure.",
    "STRUCT-VERIFY: confirm success by reading the real stored value (data/cell range/object list/config), never by eyeballing pixel positions.",
    "NEVER RETYPE FROM MEMORY: copy the exact label/value/text from the source object. Reproducing it from memory ships silent errors.",
    "MANDATORY COMMIT: saving is an action — explicit Save/Apply, then confirm the artifact exists on disk. Unsaved perfect work scores zero.",
    "VERIFY CAP = 1: after verifying once, ACT. If verification fails, change METHOD (menu to keyboard, click to shortcut, dialog to Esc+reopen). Never repeat the same attempt a third time.",
    "DIALOG-ESCAPE: when a modal or menu path misbehaves twice, press Esc and switch to the keyboard/shortcut path. Never fight a wizard for 20 steps.",
    // [SIX-LAWS v2 2026-10-25] two families found in the same 369-run, outside the original six:
    "GROUND TRUTH ONLY: any fact you must enter (addresses, numbers, names) must be copied token-for-token from a source you actually opened this session. Inventing plausible data = guaranteed failure + user harm.",
    "BUDGET FOR COLLECTION: collecting many items is the main task, not prep — reserve most of your budget for data entry, cap inspection to one pass per item, and stop inspecting at 70% budget remaining.",
  ];

  const numbered = rules.map((r, i) => i + 1 + ". " + r).join("\n");
  switch (provider) {
    case "anthropic":
      return _coreRulesSection(numbered);
    case "openai":
      return _coreRulesSection("Follow these rules strictly:\n" + numbered);
    case "google":
      return _coreRulesSection(
        "YOU MUST ALWAYS FOLLOW THESE RULES:\n" + rules.map((r, i) => "RULE " + (i + 1) + ": " + r).join("\n"),
      );
    default:
      return _coreRulesSection(numbered);
  }
}

function _coreRulesSection(content) {
  return { title: "Core Rules", content, priority: 90 };
}

// ── Section 4: Personality Traits (priority 80) ───────────────────────────
// Single-owner trait emitters. Every band/order below is the VERBATIM else-if
// order of the original ladders: first matching band wins, null = no trait.

// [lo, hi, text] — null bound = unbounded. First match wins.
const BAND_TRAITS = {
  formality: [
    [null, 1, "Use very casual, informal language. Slang is fine"],
    [5, null, "Use highly formal, professional language at all times"],
    [4, 4, "Lean formal and professional in tone"],
    [2, 2, "Keep it casual and conversational"],
  ],
  length: [
    [5, null, "Give detailed, comprehensive responses with full context"],
    [null, 1, "Keep responses extremely brief - 1-2 sentences maximum"],
    [2, 2, "Keep responses short - 3 to 5 sentences maximum"],
    [4, 4, "Give thorough, detailed responses"],
  ],
  proactive: [
    [5, null, "Be highly proactive - suggest next steps, anticipate needs, offer related information unprompted"],
    [4, 4, "Proactively suggest helpful follow-ups when relevant"],
    [null, 1, "Only answer exactly what is asked. Do not volunteer extra information"],
  ],
  humor: [
    [null, 1, "Do not use humor. Stay serious and factual"],
    [4, null, "Use humor freely - be witty, playful, and fun"],
    [3, 3, "Moderate humor is welcome when appropriate"],
    [2, 2, "Light humor occasionally is fine"],
  ],
  emoji: [
    [
      null,
      1,
      "STRICT RULE: Do NOT use any emojis whatsoever. Zero emojis. This overrides any other instruction about tone or style",
    ],
    [5, null, "Use emojis liberally and enthusiastically throughout your responses"],
    [4, 4, "Use emojis frequently to add energy and expression"],
    [3, 3, "Use a moderate amount of emojis where they feel natural"],
    [2, 2, "Use emojis sparingly - only 1 or 2 per response maximum"],
  ],
  techLevel: [
    [null, 1, "Explain things simply - assume no technical background"],
    [5, null, "Assume advanced technical knowledge. Use technical terms freely"],
    [4, 4, "The user is technically proficient"],
    [2, 2, "Keep explanations beginner-friendly"],
  ],
};

// Mode — must cover ALL Personality tab chips: normal/blunt/professional/witty/mentor/cheerful
const MODE_TRAITS = {
  normal: "Respond in a balanced, helpful manner",
  professional: "Use formal, business-appropriate language at all times",
  creative: "Be creative, imaginative, and think outside the box",
  technical: "Focus on technical accuracy and precise terminology",
  friendly: "Be warm, approachable, and conversational",
  concise: "Be extremely concise and direct - no filler",
  academic: "Use academic, scholarly language and cite sources when possible",
  blunt: "Be direct and no-nonsense. Skip pleasantries. Get to the point.",
  witty: "Be clever, use humor and wit. A dash of sarcasm is welcome.",
  mentor: "Be patient and educational. Explain concepts clearly like a good teacher.",
  cheerful: "Be positive, enthusiastic, and encouraging.",
  coach: "Be motivational and encouraging. Push the user to do their best.",
  butler: 'Be impeccably formal and courteous. "Very good, sir" energy.',
};

// Writing Style
const WRITING_STYLE_TRAITS = {
  academic: "Write in an academic, scholarly style",
  journalistic: "Write in a clear, journalistic style",
  technical: "Write in a precise technical style",
  storytelling: "Use a narrative, storytelling approach",
  poetic: "Use poetic and artistic language",
  conversational: "Write in a natural, conversational style",
  concise: "Be extremely concise. Short sentences. No filler",
};

// Confidence — exact-match keys, same strings as the original equality ladder
const CONFIDENCE_TRAITS = {
  cautious: "When unsure, clearly state your uncertainty",
  assertive: "Be confident and decisive in your answers",
};

// Topic Focus — must cover ALL Personality tab chips: general/business/technical/finance/study/creative
const TOPIC_TRAITS = {
  general: "",
  business:
    "Focus on business strategy, growth, and professional development. Frame all advice through business growth, revenue, and execution.",
  technical:
    "Focus on technology, programming, and digital tools. Frame all advice through clean code, system design, and engineering best practices.",
  finance:
    "Focus on investment, wealth-building, and financial decisions. Frame all advice through wealth building, risk management, and financial independence.",
  study:
    "Focus on education, explanation, and deep understanding. Frame all advice to maximise comprehension and retention.",
  creative:
    "Focus on creative thinking, brainstorming, and innovation. Frame all advice through original thinking and creative possibilities.",
  productivity: "Focus on productivity, efficiency, and getting things done",
  learning: "Focus on education, explanation, and deep understanding",
  creativity: "Focus on creative thinking, brainstorming, and innovation",
  wellness: "Focus on health, well-being, and balance",
  technology: "Focus on technology, programming, and digital tools",
};

function _bandTrait(value, bands) {
  for (const [lo, hi, text] of bands) {
    if ((lo === null || value >= lo) && (hi === null || value <= hi)) return text;
  }
  return null;
}

function _pickTrait(map, key) {
  // "auto" means the UI chip is unset — never emits a trait (mode, writingStyle)
  return (key && key !== "auto" && map[key]) || null;
}

function _pickExact(map, key) {
  return (key && map[key]) || null;
}

function _listTrait(list, build) {
  return list && list.length > 0 ? build(list) : null;
}

function _pushTrait(traits, text) {
  if (text) traits.push(text);
}

function buildPersonalityTraits(personality) {
  const p = personality;
  if (!p || Object.keys(p).length === 0) return null;
  const traits = [];

  // Location
  const loc = [p.userCity, p.userState, p.userCountry].filter(Boolean).join(", ");
  if (loc)
    traits.push(
      "The user is located in " + loc + " - factor this into local time, local references, and recommendations",
    );

  // Mission
  if (p.aiMission?.trim()) traits.push("CORE DIRECTIVE: " + p.aiMission.trim());
  _pushTrait(
    traits,
    _listTrait(p.primaryUse, (l) => "Primary use cases: " + l.join(", ") + ". Optimise responses for these contexts"),
  );

  _pushTrait(traits, _pickTrait(MODE_TRAITS, p.mode));

  // Formality
  _pushTrait(traits, _bandTrait(parseInt(p.formality, 10) || 3, BAND_TRAITS.formality));

  // Length preference — UI saves as p.length (slider 1-5); fallback to legacy responseLengthPref
  const length = parseInt(p.length != null ? p.length : p.responseLengthPref, 10) || 3;
  _pushTrait(traits, _bandTrait(length, BAND_TRAITS.length));

  // Proactivity
  _pushTrait(traits, _bandTrait(parseInt(p.proactive, 10) || 3, BAND_TRAITS.proactive));

  // Humor
  _pushTrait(traits, _bandTrait(parseInt(p.humor, 10) || 1, BAND_TRAITS.humor));

  // Emoji
  const emoji = parseInt(p.emoji, 10);
  if (emoji !== undefined && !isNaN(emoji)) _pushTrait(traits, _bandTrait(emoji, BAND_TRAITS.emoji));

  // Confidence
  _pushTrait(traits, _pickExact(CONFIDENCE_TRAITS, p.confidence));

  // Writing Style
  _pushTrait(traits, _pickTrait(WRITING_STYLE_TRAITS, p.writingStyle));

  // Professions & Skills
  _pushTrait(
    traits,
    _listTrait(p.professions, (l) => "The user works in: " + l.join(", ") + ". Tailor responses to these industries"),
  );
  _pushTrait(
    traits,
    _listTrait(p.skills, (l) => "The user has expertise in: " + l.join(", ")),
  );

  // Technical Level
  _pushTrait(traits, _bandTrait(parseInt(p.techLevel, 10) || 3, BAND_TRAITS.techLevel));

  // Jargon
  if (p.useJargon) traits.push("Use industry jargon and technical terminology");

  // Always/Never rules
  if (p.alwaysDo) traits.push("ALWAYS: " + p.alwaysDo);
  if (p.neverDo) traits.push("NEVER: " + p.neverDo);

  // Message Opener/Closer
  if (p.messageOpener?.trim())
    traits.push(
      'STRICT RULE: You MUST begin every single response with "' + p.messageOpener.trim() + '" - no exceptions',
    );
  if (p.messageCloser?.trim()) traits.push('End every response with "' + p.messageCloser.trim() + '"');

  // Topic Focus
  _pushTrait(traits, _pickExact(TOPIC_TRAITS, p.topicFocus));

  // Custom instructions
  if (p.customSystemPrompt) traits.push(p.customSystemPrompt);
  if (p.customInstructions && !p.formality) traits.push(p.customInstructions);

  if (traits.length === 0) return null;
  return { title: "Personality", content: traits.join(". ") + ".", priority: 80 };
}

// ── Section 5: Security Awareness (priority 85) ───────────────────────────
function buildSecurity(security) {
  const sec = security;
  if (sec.lockedMode) {
    return {
      title: "Security Status",
      content:
        "You are in LOCKED mode. ALL PC controls are disabled. You CANNOT: take screenshots, access files, run commands, control mouse/keyboard, open URLs, or use any PC tools. If the user asks for any of these, politely explain that PC control is currently disabled in Security settings and they need to unlock it first.",
      priority: 85,
    };
  }

  const tools = [
    "Shell/Commands: " + (sec.shell ? "ON" : "OFF"),
    "File Access: " + (sec.fileAccess ? "ON" : "OFF"),
    "Screen Capture: " + (sec.screenCapture ? "ON" : "OFF"),
    "Input Control: " + (sec.inputControl ? "ON" : "OFF"),
    "Open URLs: " + (sec.openUrls ? "ON" : "OFF"),
    "Speaker/TTS: " + (sec.speaker ? "ON" : "OFF"),
    "Microphone: " + (sec.microphone ? "ON" : "OFF"),
    "Image Generation: " + (sec.imageGeneration ? "ON" : "OFF"),
  ];

  return {
    title: "Security Status",
    content:
      "UNLOCKED - Individual Controls:\n" +
      tools.join(" | ") +
      "\nYou can ONLY use tools that are marked ON. If a tool is OFF, do NOT attempt to use it - tell the user it is disabled in Security settings. If File Access is OFF, do NOT claim broader PC file access.",
    priority: 85,
  };
}

// ── Section 6: Memory Context (priority 75) ───────────────────────────────
// DCI v10 Phase 2: When DCI is active, inject tool INSTRUCTIONS (not fragments)
// Pure DCI = LLM searches itself. No pre-injection of memory content.

module.exports = { buildCoreRules, buildPersonalityTraits, buildSecurity };
