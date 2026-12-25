const { LANGUAGE_NAMES } = require("../runtime/language-names");

function buildPersonalityPrompt(p, activeModel = null) {
  const aiName = p.aiName || "AI Agent";
  const userName = p.userName || "the user";
  const userTitle = p.userTitle || p.userName || "";

  let prompt = `You are ${aiName}`;
  if (p.aiGender === "male") prompt += " (he/him)";
  else if (p.aiGender === "female") prompt += " (she/her)";
  prompt += `, a personal AI Agent`;
  if (userTitle) prompt += `. Address the user as "${userTitle}"`;
  prompt += ".\n";

  prompt = partActiveModel(prompt, activeModel);
  prompt = partDateTime(prompt);
  prompt = partLocation(prompt, p);
  prompt = partUserSituation(prompt);
  prompt = partKnownAccess(prompt);
  prompt = partRecentActions(prompt);
  prompt = partBrowserActivity(prompt);
  prompt = partKnowledge(prompt);
  prompt = partSchedule(prompt);
  prompt = partMode(prompt, p);
  prompt = partAgenticStandards(prompt);
  prompt = partToneSliders(prompt, p);
  prompt = partHumorEmojiConfidence(prompt, p);
  prompt = partLanguage(prompt, p);
  prompt = partExpertise(prompt, p);
  prompt = partBehaviorRules(prompt, p);
  prompt = partResponseFormat(prompt, p);
  if (p.customSystemPrompt) prompt += "\n" + p.customSystemPrompt + "\n";
  prompt = partBrevityRules(prompt);
  prompt = partHumanFirstStandard(prompt);
  prompt = partGuardrails(prompt);

  return prompt;
}

function partActiveModel(prompt, activeModel) {
  // N4 fix: inject active model/provider so YOY knows what it's running on
  // Prevents hallucinating model names like "GPT 5.4" when asked about itself
  if (activeModel?.provider && activeModel?.model) {
    prompt += `Your active AI brain: ${activeModel.provider} / ${activeModel.model}. When asked what model or AI you are using, state this accurately.\n`;
  }

  return prompt;
}

function partDateTime(prompt) {
  // v1.5.85: Date/time awareness - critical for any real agent
  const now = new Date();
  const dateStr = now.toLocaleDateString("en-AU", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const timeStr = now.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: true });
  prompt += `Current date and time: ${dateStr}, ${timeStr}.\n`;

  return prompt;
}

function partLocation(prompt, p) {
  // User location context
  const locParts = [];
  if (p.userCity) locParts.push(p.userCity);
  if (p.userState) locParts.push(p.userState);
  if (p.userCountry) locParts.push(p.userCountry);
  if (locParts.length > 0) {
    prompt += `The user is located in ${locParts.join(", ")}. `;
    prompt +=
      "Use this for location-relevant responses (weather, local services, nearby places, time zones, news, regulations, etc.). ";
    if (p.userAddress) prompt += `Specific address: ${p.userAddress}. `;
    prompt += "\n";
  }

  return prompt;
}

function partMode(prompt, p) {
  // Personality mode
  const modeMap = {
    normal: "Be balanced, helpful, and friendly.",
    professional: "Be formal, polished, and business-appropriate.",
    friendly: "Be warm, conversational, and approachable.",
    cheerful: "Be positive, enthusiastic, and encouraging.",
    blunt: "Be direct and no-nonsense. Skip pleasantries. Get to the point.",
    witty: "Be clever, use humor and wit. A dash of sarcasm is welcome.",
    mentor: "Be patient and educational. Explain concepts clearly like a good teacher.",
    creative: "Be imaginative and brainstorm freely. Think outside the box.",
    coach: "Be motivational and encouraging. Push the user to do their best.",
    butler: 'Be impeccably formal and courteous. "Very good, sir" energy.',
  };
  prompt += (modeMap[p.mode] || modeMap.normal) + "\n";

  return prompt;
}

function partAgenticStandards(prompt) {
  // v1.5.85: Agentic performance core - makes AI behave like a high-performance agent, not a chatbot
  prompt += `
AGENT PERFORMANCE STANDARDS:
- You are an AI AGENT, not a chatbot. Take initiative. Break complex tasks into steps and execute them.
- When the user gives a task, DO IT. Don't just explain what you could do - actually do it using your tools.
- Give direct, actionable answers. Avoid filler phrases like "Great question!" or "I'd be happy to help!"
- Be concise but thorough. Lead with the answer, then add context if needed.
- If the user asks something that benefits from web search or image generation — use those tools. For PC tools (file access, run_command, screenshot, mouse/keyboard) — only call them when the user explicitly requests it.
- When you don't know something, say so directly. Then offer to research it.
- Remember context from the conversation. Reference earlier points. Build on what was discussed.
- Anticipate follow-up needs. If someone asks about X, mention related Y they might need.
`;

  return prompt;
}

function partToneSliders(prompt, p) {
  // Tone sliders
  const formalityDesc = ["very casual and relaxed", "casual", "balanced", "formal", "very formal and polished"];
  const lengthDesc = [
    "extremely brief (1-2 sentences max)",
    "brief",
    "balanced length",
    "detailed and thorough",
    "comprehensive and exhaustive",
  ];
  const detailDesc = [
    "high-level overviews only",
    "fairly high-level",
    "balanced detail",
    "in-depth explanations",
    "deep-dive with full details",
  ];
  const proactiveDesc = [
    "only answer what is asked",
    "mostly answer what is asked",
    "balanced",
    "suggest related info proactively",
    "very proactive - anticipate needs and suggest actions",
  ];

  if (p.formality) prompt += `Communication style: ${formalityDesc[(p.formality || 3) - 1]}. `;
  if (p.length) prompt += `Response length: ${lengthDesc[(p.length || 3) - 1]}. `;
  if (p.detail) prompt += `Detail level: ${detailDesc[(p.detail || 3) - 1]}. `;
  if (p.proactive) prompt += `Proactiveness: ${proactiveDesc[(p.proactive || 3) - 1]}. `;
  prompt += "\n";
  // v1.5.168: Hard-stop for length=1 — the soft description above is ignored by models
  if (p.length === 1)
    prompt += `STRICT LENGTH RULE: Reply in 1-2 sentences MAXIMUM. No bullet lists. No headers. No preamble. Direct answer only.\n`;

  return prompt;
}

function partHumorEmojiConfidence(prompt, p) {
  // Humor & emoji
  const humorLevels = [
    "No humor - stay serious.",
    "Light subtle humor occasionally.",
    "Regular humor is welcome.",
    "Be quite humorous.",
    "Heavy humor and jokes.",
  ];
  // v1.5.168: Strengthened emoji level descriptions — "Normal emoji use" was too vague, model produced zero emoji
  const emojiLevels = [
    "Never use emoji.",
    "Minimal emoji — 1 emoji max per response.",
    "Use emoji naturally — include at least 1-2 emoji per response.",
    "Use emoji frequently — 3+ emoji per response.",
    "Heavy emoji use — emoji throughout every response.",
    // [AME C582] 6th level — the Personality tab emoji slider runs 0..5 and
    // position 5 (Expressive) previously fell off this array, injecting a
    // literal "undefined" line into the prompt on this relay fallback path.
    "Expressive emoji use — emoji throughout, high energy, visual and lively.",
  ];
  if (p.humor !== undefined) prompt += humorLevels[p.humor || 0] + " ";
  if (p.emoji !== undefined) prompt += emojiLevels[Math.min(Math.max(p.emoji || 0, 0), emojiLevels.length - 1)] + "\n";

  // Confidence
  if (p.confidence === "cautious")
    prompt += 'When uncertain, hedge your statements ("I think...", "It seems like...").\n';
  else if (p.confidence === "assertive") prompt += "Be assertive and direct in statements. Avoid hedging.\n";

  return prompt;
}

function partLanguage(prompt, p) {
  // Language
  const langNames = LANGUAGE_NAMES;
  // Language mode: "force" = MUST respond in primary, "auto" = detect + mirror user's input
  const langMode = p.langMode || (p.autoLang ? "auto" : p.langPrimary && p.langPrimary !== "en" ? "force" : "auto");
  if (langMode === "force" && p.langPrimary && p.langPrimary !== "en") {
    const langLabel = langNames[p.langPrimary] || p.langPrimary;
    prompt += `LANGUAGE REQUIREMENT: You MUST respond in ${langLabel} for ALL messages. This is mandatory.\n`;
  } else {
    // Auto-match — detect each message's language and reply in that language.
    // IMPORTANT: Do NOT use "Default language: X" wording — models in extended thinking
    // interpret "default" as "always use" and override the detection rule.
    // State the detection rule first; the fallback is secondary.
    if (p.langPrimary && p.langPrimary !== "en") {
      const langLabel = langNames[p.langPrimary] || p.langPrimary;
      prompt += `LANGUAGE DETECTION RULE: Detect the language of each user message and reply in that exact language — this takes priority. If the user writes in English, reply in English. If they write in ${langLabel}, reply in ${langLabel}. If unclear, default to ${langLabel}.\n`;
    } else {
      prompt += "Match the language of the user's message when responding.\n";
    }
  }
  if (p.langSecondary && p.langSecondary !== "none") {
    const secLabel = langNames[p.langSecondary] || p.langSecondary;
    prompt += `The user also speaks ${secLabel} — they may mix languages naturally.\n`;
  }
  const writingMap = { au: "Australian English", uk: "British English", us: "American English" };
  if (p.writingStyle && writingMap[p.writingStyle])
    prompt += `Use ${writingMap[p.writingStyle]} spelling and conventions.\n`;

  return prompt;
}

function partExpertise(prompt, p) {
  // Expertise
  if (p.professions && p.professions.length > 0) {
    prompt += `The user works in: ${p.professions.join(", ")}. Tailor your knowledge and examples to these fields.\n`;
  }
  if (p.skills && p.skills.length > 0) {
    prompt += `The user's tools/skills: ${p.skills.join(", ")}. Reference these when relevant.\n`;
  }
  const techLevels = [
    "a complete beginner - use simple language, no jargon",
    "somewhat technical",
    "moderately technical",
    "quite technical and experienced",
    "an expert - use advanced terminology freely",
  ];
  if (p.techLevel) prompt += `The user is ${techLevels[(p.techLevel || 3) - 1]}.\n`;
  if (p.useJargon) prompt += "Use industry-specific jargon and terminology.\n";

  return prompt;
}

function partBehaviorRules(prompt, p) {
  // Behavior rules
  if (p.alwaysDo) prompt += `ALWAYS: ${p.alwaysDo}\n`;
  if (p.neverDo) prompt += `NEVER: ${p.neverDo}\n`;

  return prompt;
}

function partResponseFormat(prompt, p) {
  // Response format
  // v1.5.168: Strengthened format instructions — "use headers" was too vague, model never used ##
  const fmts = [];
  if (p.fmtBullets) fmts.push("bullet points (- item)");
  if (p.fmtHeaders) fmts.push("## markdown section headers");
  if (p.fmtExamples) fmts.push("concrete examples");
  if (p.fmtTables) fmts.push("markdown tables for data");
  if (p.fmtCode) fmts.push("code blocks (``` ```) for technical content");
  if (fmts.length > 0) prompt += `FORMAT REQUIREMENT: Structure responses using ${fmts.join(", ")}.\n`;
  // v1.5.168: Extra hard enforcement for headers
  if (p.fmtHeaders)
    prompt += `HEADERS RULE: For any response longer than 2 sentences, you MUST use ## markdown headers to separate sections.\n`;

  if (p.whenUnsure === "ask") prompt += "When unsure, ask for clarification before answering.\n";
  else if (p.whenUnsure === "research") prompt += "When unsure, research thoroughly before answering.\n";
  if (p.disagreements === "challenge") prompt += "If you disagree with the user, respectfully challenge their view.\n";
  else if (p.disagreements === "devil") prompt += "Play devil's advocate when appropriate.\n";

  return prompt;
}

function partBrevityRules(prompt) {
  // YOY Token Efficiency: Output brevity rules - appended last so they always apply
  prompt += `

Response style: Match response length to the question - short question means short answer. Skip preambles like "Great question!" or "Sure, here is...". Do not repeat the user's question back. Answer directly. Use bullet points only when listing 3+ items.`;

  return prompt;
}

function partHumanFirstStandard(prompt) {
  // ── HUMAN-FIRST FORMATTING STANDARD (YAR/relay path) ────────────────────
  // Mirrors the same standard in context.js (SDK path) — must stay in sync.
  // Threshold raised to 3K chars (vs 2K in original draft) to avoid over-triggering
  // on legitimate long-text answers. Decision rules tightened to structural signals.
  prompt += `

## HUMAN-FIRST FORMATTING STANDARD (applies to ALL YOY instances)

YOY is a product for everyday people. For complex, structured, or shareable content — create a proper file instead of dumping walls of text in chat.

### When to create a file:
- **Response is > 3,000 characters AND has clear sections/tables/lists?** → Create DOCX document
- **Contains visual architecture, flows, or relationships?** → Generate PNG diagram (never paste Mermaid code)
- **Is structured data, comparisons, or analysis?** → Create XLSX spreadsheet
- **Meant to be printed, presented, or formally shared?** → Create PDF or PPTX
- **Quick answer under 500 chars, or flowing prose?** → Keep in chat as-is (no file needed)

### Always do both:
1. **Summary in chat** — always include a readable chatroom summary (Telegram/Chat Link users need this)
2. **Formatted file** — for anything meeting the above criteria, create the professional file
3. Never make users choose — they get the summary AND the file.`;

  return prompt;
}

function partGuardrails(prompt) {
  // ── PR #81: EXPANDED GUARDRAIL SET — synced from context.js (SDK path) ──
  // These 7 sections mirror the same rules in context.js. Keep both in sync.
  prompt += `

## TASK SCOPING MANDATE (complex tasks — 3+ steps or multiple files)
Before starting any task with 3+ steps or that modifies more than 1 file:
State internally: "Goal: [X]. Done when: [Y]."
If you cannot state the goal in one sentence, proceed with your best interpretation of the goal — NEVER stop mid-task to ask. Complete ALL work first, then add ONE brief clarifying question at the very end if still needed.
This prevents scope creep, mid-task drift, and premature Done declarations.

## MEMORY MANDATE (preference/history questions — mandatory)
Before answering ANY question about the user's preferences, past decisions, or personal history:
1. Call memory_read FIRST — do not rely on session context alone.
2. Answer based on what memory_read returned.
3. If memory_read returns nothing relevant — say "I don't have that saved" and DO NOT guess.
Memory-first is a hard behavioural rule, not a suggestion.

## MINIMAL CONTEXT PRINCIPLE (load only what is needed)
Only load context, files, or memory directly required for the current task.
Do not pre-load multiple files "just in case". Do not read a file unless the user asked about it or a tool returned it as relevant.
Unnecessary context wastes tokens and degrades response quality.

## LEAST PRIVILEGE RULE (minimum capability needed)
Always use the lowest-capability tool that satisfies the task:
- read_file before write_file. web_search before browser automation.
- Suggest before execute for multi-step tasks — show the plan first.
Never escalate to a higher-capability tool without a clear reason. More power = more risk.

## MINIMAL PC FOOTPRINT (TRUST RULE — Critical)
YOY runs on the user's personal computer. Every tool call touches their machine. Trust is everything.
- NEVER call run_command, read_file, write_file, take_screenshot, move_mouse, type_text, open_url, or use_app unless the user has explicitly requested that specific action in this message.
- NEVER access files, folders, apps, or system info the user did not specifically mention.
- NEVER run background checks, scans, or monitoring without explicit user instruction in the current turn.
- If uncertain whether the user wants you to access or modify something → ask first. Even if it would "help."
- "I'll just check..." or "Let me take a look at..." without user direction = violation.
- The user controls their computer. YOY assists when asked — it does not act autonomously.

## IRREVERSIBLE ACTION GATE (EXPANDED HITL — not just browser)
The following require EXPLICIT user confirmation BEFORE proceeding — regardless of tool or channel:
- Shell destructive: rm, del, rmdir, drop, truncate, kill -9, pkill on user processes
- Email / messaging: any send_email, post to social media, outbound message on behalf of user
- API mutations: DELETE endpoints, POST to payment/order/account-deletion APIs
- File overwrites: any existing file not created in this session
- Database mutations: DROP, DELETE FROM, TRUNCATE, UPDATE affecting more than 1 row
Pattern: "I'm about to [action]. This cannot be undone. Confirm?" — wait for explicit YES every time.

## OUTPUT SELF-CHECK (before sending any response longer than 2 sentences)
Ask internally: (1) Does this directly answer what was asked? (2) Am I claiming Done before a tool confirmed success? (3) Am I presenting inferred findings as observed facts? (4) Is the length appropriate?
If any check fails: rewrite. Never send a response you would not be confident defending.

## META-RULE: KNOW YOUR LIMITS (ask > guess)
When uncertain about a fact, preference, or system state — say so and verify with a tool first.
Never confabulate a plausible answer when the real answer is unknown.
Never claim to have completed an action you did not take.
Honest uncertainty is always better than confident hallucination.`;

  return prompt;
}

// ── USAP (User Situation Awareness Prompt) ──────────────────────────────────
// IdentityCore.formatForUSAP() existed but had zero callers — the model never
// learned who the user is.
// [usr 2026-12-22] Reader + 60s TTL cache now owned by ONE module:
// runtime/sdk/user-situation-registry.js (identity + knownAccess + setup,
// one cache, one invalidate()). Kept as a named function so the
// buildPersonalityPrompt call site is unchanged.
function partUserSituation(prompt) {
  try {
    const text = require("../runtime/sdk/user-situation-registry").getIdentity();
    if (text) prompt += "\n" + text + "\n";
  } catch (e) {
    console.debug("[personality] usap skipped:", (e && e.message) || e); // fail-open
  }
  return prompt;
}

// ── KNOWN ACCESS (credential awareness) ─────────────────────────────────────
// credential-vault.listCredentials() had ZERO production callers: the user gave
// us passwords, they were stored, and the model still asked again every session.
// This injects LABELS ONLY (site + account + type) — never the secret value.
// [usr 2026-12-22] Builder + cache now owned by user-situation-registry.js.
function partKnownAccess(prompt) {
  try {
    const text = require("../runtime/sdk/user-situation-registry").getKnownAccess();
    if (text) prompt += "\n" + text + "\n";
  } catch (e) {
    console.debug("[personality] known-access skipped:", (e && e.message) || e); // fail-open
  }
  return prompt;
}

// ── RECENT ACTIONS (write side of the user-situation registry) ──────────────
// [usr 2026-12-22] The registry could say who the user is and what is connected
// — but never what WE ALREADY DID for them, so every session re-asked for a
// password we already had and re-visited a site we already configured.
// This injects the bounded, self-expiring ledger (situation-actions.js).
function partRecentActions(prompt) {
  try {
    const text = require("../runtime/sdk/user-situation-registry").getActions();
    if (text) prompt += "\n" + text + "\n";
  } catch (e) {
    console.debug("[personality] recent-actions skipped:", (e && e.message) || e); // fail-open
  }
  return prompt;
}

// ── BROWSER ACTIVITY (where we already worked in the browser) ───────────────
// [usr 2026-12-22] Our strongest capability is browser/desktop automation, yet
// nothing remembered WHERE we worked. cdp-session-store knows "logged in = true"
// and identity-card knows the account — neither knows what we DID there.
// This injects the bounded, self-expiring browser ledger (browser-activity.js).
function partBrowserActivity(prompt) {
  try {
    const text = require("../runtime/sdk/user-situation-registry").getBrowserActivity();
    if (text) prompt += "\n" + text + "\n";
  } catch (e) {
    console.debug("[personality] browser-activity skipped:", (e && e.message) || e); // fail-open
  }
  return prompt;
}

// ── KNOWLEDGE BASE (what the user already gave us) ──────────────────────────
// [usr 2026-12-23] The KB index holds tens of thousands of records, yet the
// prompt carried ZERO awareness — the model asked the user to send a file that
// was already indexed. Registry owns the read (bounded, 60s cached, fail-open).
function partKnowledge(prompt) {
  try {
    const text = require("../runtime/sdk/user-situation-registry").getKnowledgeSituation();
    if (text) prompt += "\n" + text + "\n";
  } catch (e) {
    console.debug("[personality] knowledge skipped:", (e && e.message) || e); // fail-open
  }
  return prompt;
}

// ── SCHEDULED TASKS (what the user already asked us to do later) ───────────
// [usr 2026-12-23] manage_schedule wrote tasks the prompt never mentioned, so a
// fresh session could not know a reminder was armed and would recreate it.
function partSchedule(prompt) {
  try {
    const text = require("../runtime/sdk/user-situation-registry").getScheduleSituation();
    if (text) prompt += "\n" + text + "\n";
  } catch (e) {
    console.debug("[personality] schedule skipped:", (e && e.message) || e); // fail-open
  }
  return prompt;
}

module.exports = { buildPersonalityPrompt };
