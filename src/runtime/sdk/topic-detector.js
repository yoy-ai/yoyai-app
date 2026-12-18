/* eslint-disable security/detect-unsafe-regex --
 * The three shift detectors are literal-phrase alternations over a user message. The matcher input is capped at
MAX_CLASSIFY_CHARS at the call site, so cost is bounded regardless of message size.
 */
/**
 * YOY Topic Detector — Detects topic/task shifts in conversation
 *
 * Classifies each new user message relative to recent history to detect
 * when the user has switched topics or tasks. On a detected shift, the
 * ACO uses this signal to close the current topic into a compact Topic Card
 * — preserving key decisions/files/status without burning full tokens.
 *
 * Zero API calls — pure heuristic (fast, always available).
 */

// ── Shift signal keywords ─────────────────────────────────────────────────────
// Hard explicit shifts — user is clearly changing task
// [Multilingual 2026-08-23] CJK alternatives appended — no \b around CJK
// (word boundaries don't apply to ideographs).
const HARD_SHIFT_RX = /\b(let'?s\s+(now|do|work\s+on|switch\s+to|start|talk\s+about)|can\s+we\s+(do|work\s+on|switch|move\s+to|talk\s+about|now\s+do)|moving\s+on|next\s+(topic|task|thing|item)|forget\s+(that|this|the\s+\w+)|different\s+(topic|task|thing|question)|new\s+(topic|task|question|issue|problem)|set\s+that\s+aside|park\s+that|change\s+of\s+(topic|subject|direction)|actually[,\s]+let'?s|ok[,\s]+new\s+plan|reset|start\s+over|changing\s+gears?|pivot)\b|轉話題|換話題|换个话题|講另一|说另一|講第二樣|说第二件|新任務|新任务|新話題|新话题|另一個任務|另一个任务|唔講呢個|不說這個了|不说了|算數|當我冇講|当我没说|改為講|讲别的/i;
// Soft context shifts — possible topic change
// The phrase matchers below are large alternations over free text; a pathological message could make them
// slow. Classification never needs more than the opening of a message, so the input is bounded here — the
// bound is what makes the matchers safe, and it is enforced at the call site, not by trusting the regex.
const MAX_CLASSIFY_CHARS = 4000;

const SOFT_SHIFT_RX = /\b(by\s+the\s+way|btw|also[,\s]+can\s+you|quick\s+question|unrelated\s+(question|thing)|on\s+a\s+different\s+note|speaking\s+of\s+which|one\s+more\s+thing|another\s+(thing|question|task|issue)|quick\s+one|separate\s+(question|issue|matter))\b|順便問|顺便问|另外問|另外问|另外[，,]?有|有個問題|有个问题|講開又講|讲开又讲|對了|对了|話說回來|话说回来|唔該問埋|還有|还有/i;
// Return to prior topic
const RETURN_RX = /\b(back\s+to|return\s+to|going\s+back|let'?s\s+go\s+back|resume\s+(the|that|working)|continue\s+(the|that|with\s+the)|picking\s+up\s+(from|where)|where\s+were\s+we|what\s+were\s+we\s+(doing|working))\b|講返|讲回|返去|回去講|说回|返回之前|返返去|翻返去|繼續返|继续回/i;
// Domain vocabulary buckets — if new message is purely in a different domain, soft shift
const DOMAIN_BUCKETS = {
  code: /\b(function|class|method|variable|bug|error|fix|deploy|git|branch|PR|commit|test|debug|compile|import|export|module|api|endpoint|database|schema|migration)\b/i,
  design:
    /\b(ui|ux|design|layout|color|font|button|icon|wireframe|mockup|figma|svg|css|style|component|screen|responsive)\b/i,
  writing:
    /\b(write|draft|email|blog|post|article|report|document|essay|paragraph|sentence|tone|voice|content|copy|message|letter)\b/i,
  data: /\b(spreadsheet|table|column|row|chart|graph|csv|excel|numbers|formula|pivot|dashboard|analytics|metric|kpi)\b/i,
  research:
    /\b(research|look\s+up|find\s+out|what\s+is|who\s+is|explain|define|how\s+does|compare|difference\s+between|search)\b/i,
  planning:
    /\b(plan|strategy|roadmap|timeline|milestone|goal|objective|priority|schedule|meeting|agenda|brief|spec)\b/i,
};

/**
 * Detect if the new user message represents a topic shift relative to recent history.
 *
 * @param {string} newMessage — incoming user message
 * @param {Array}  history    — recent conversation history [{role, content/text}]
 * @returns {{ shift: boolean, type: 'none'|'soft'|'hard'|'return', confidence: number, label: string }}
 */
function detectTopicShift(newMessage = "", history = []) {
  if (!newMessage || history.length < 4) {
    return { shift: false, type: "none", confidence: 0, label: "" };
  }

  // [2026-11-20 Charles] ROOT CAUSE of the fleet-wide "Assignment to constant variable" turn failure.
  // A later cap was added as `msg = String(msg || "").slice(0, MAX_CLASSIFY_CHARS)` — an assignment to the
  // const above — so EVERY caller with a non-empty message and 4+ history entries threw TypeError before any
  // detection ran. The user only ever saw `⚠️ AI error: Assignment to constant variable.` and agents with long
  // conversations could not answer at all (a fresh instance worked, which is why this hid for weeks).
  // The cap is now part of the declaration, so no second binding exists to accidentally assign to.
  const msg = String(newMessage || "").toLowerCase().trim().slice(0, MAX_CLASSIFY_CHARS);

  // Hard explicit shift signal
  // The phrase matchers are large alternations; the input is capped at declaration so match cost stays bounded
  // regardless of what a caller passes in.
  if (HARD_SHIFT_RX.test(msg)) {
    return { shift: true, type: "hard", confidence: 0.95, label: _extractTopicLabel(newMessage) };
  }

  // Explicit return to prior topic
  if (RETURN_RX.test(msg)) {
    return { shift: true, type: "return", confidence: 0.9, label: _extractTopicLabel(newMessage) };
  }

  // Soft shift signal
  if (SOFT_SHIFT_RX.test(msg)) {
    return { shift: true, type: "soft", confidence: 0.65, label: _extractTopicLabel(newMessage) };
  }

  // Domain shift detection — compare message domain vs last 3 exchanges
  const recentText = history
    .slice(-6)
    .map((m) => (m.content || m.text || "").toLowerCase())
    .join(" ");

  let newMsgDomain = null;
  let recentDomain = null;
  let newScore = 0;
  let recentScore = 0;

  for (const [domain, rx] of Object.entries(DOMAIN_BUCKETS)) {
    // BUGFIX: the bucket regexes carry only /i, so String.match() returns at most
    // ONE element. newScore could therefore never reach the ">= 2" gate below, so
    // the domain-shift branch was unreachable dead code and a genuine topic change
    // (e.g. code talk -> design talk) was never detected. Count occurrences with a
    // global clone built fresh per iteration, so lastIndex state cannot leak.
    const grx = new RegExp(rx.source, "gi");
    const n = (msg.match(grx) || []).length;
    const r = (recentText.match(grx) || []).length;
    if (n > newScore) {
      newScore = n;
      newMsgDomain = domain;
    }
    if (r > recentScore) {
      recentScore = r;
      recentDomain = domain;
    }
  }

  // Domain shift with some confidence if domains differ significantly
  if (newMsgDomain && recentDomain && newMsgDomain !== recentDomain && newScore >= 2 && recentScore >= 3) {
    return { shift: true, type: "soft", confidence: 0.55, label: _extractTopicLabel(newMessage) };
  }

  return { shift: false, type: "none", confidence: 0, label: "" };
}

/**
 * Extract a short label from the message to name the topic card.
 * @private
 */
function _extractTopicLabel(msg = "") {
  // Strip common filler starters
  const cleaned = msg
    .replace(/^(let'?s|can\s+we|ok[,\s]+|actually[,\s]+|so[,\s]+|now[,\s]+|hey[,\s]+)/i, "")
    .replace(/\?$/, "")
    .trim();

  // Take first 6 words
  const words = cleaned.split(/\s+/).slice(0, 6).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Build a compact Topic Card from a slice of conversation history.
 * Used to summarise a completed topic before compressing it away.
 *
 * Format is structured (proven best by Factory.ai research) — NOT free-form prose.
 * Preserves: decisions, files, current status, unresolved items.
 *
 * @param {Array}  historySlice — messages for this topic [{role, content/text}]
 * @param {string} [label]      — topic label
 * @returns {string} compact card text (~300-500 chars)
 */
function buildTopicCard(historySlice = [], label = "Prior Topic") {
  if (!historySlice || historySlice.length === 0) return "";

  const userMsgs = historySlice
    .filter((m) => m.role === "user")
    .map((m) => (m.content || m.text || "").trim())
    .filter(Boolean);

  const asMsgs = historySlice
    .filter((m) => m.role === "assistant")
    .map((m) => (m.content || m.text || "").trim())
    .filter(Boolean);

  // Heuristic extraction — pull key signals from AI responses
  const allText = asMsgs.join(" ");
  const decisions = _extractLines(
    allText,
    /\b(decided|agreed|will\s+use|chose|going\s+with|confirmed|locked|merged|deployed|fixed|resolved)\b/i,
    3,
  );
  const files = _extractFileRefs(allText, 5);
  const status = _extractLines(
    allText,
    /\b(done|complete|finished|merged|deployed|✅|pending|blocked|in\s+progress|waiting)\b/i,
    2,
  );
  const unresolved = _extractLines(
    allText,
    /\b(TODO|pending|still\s+need|not\s+yet|next\s+step|follow.?up|open\s+question|need\s+to|should\s+also)\b/i,
    3,
  );

  const ts = new Date().toLocaleDateString("en-AU", { day: "numeric", month: "short" });
  let card = `[TOPIC CARD — ${label} | ${ts}]\n`;
  if (userMsgs.length > 0) card += `Task: ${userMsgs[0].slice(0, 120)}\n`;
  if (decisions.length) card += `Decisions: ${decisions.join("; ")}\n`;
  if (files.length) card += `Files: ${files.join(", ")}\n`;
  if (status.length) card += `Status: ${status[0]}\n`;
  if (unresolved.length) card += `Open: ${unresolved.join("; ")}\n`;

  return card.trim();
}

/** Extract up to maxN sentences containing a regex match. @private */
function _extractLines(text, rx, maxN = 3) {
  const sentences = text
    .split(/[.!?\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 10 && s.length < 200);
  return sentences
    .filter((s) => rx.test(s))
    .slice(0, maxN)
    .map((s) => s.replace(/\s+/g, " "));
}

/** Extract file path references from text. @private */
function _extractFileRefs(text, maxN = 5) {
  const rx = /\b(src\/[\w/.]+\.js|[\w-]+\.(?:js|ts|json|md|html|css|py)|[\w/-]+\/[\w-]+\.js)\b/g;
  const matches = [...new Set(text.match(rx) || [])];
  return matches.slice(0, maxN);
}

module.exports = { detectTopicShift, buildTopicCard };
