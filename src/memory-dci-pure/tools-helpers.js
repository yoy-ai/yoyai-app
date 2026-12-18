/**
 * tools-helpers — pure text/keyword/grouping helpers extracted from tools.js
 * (AME monster-file slice: tools.js was 44KB > 40KB red line).
 *
 * Zero behaviour change — these were pure instance methods (no `this`),
 * lifted to module functions and re-bound onto DCITools in its constructor.
 */

const { extractWords, keepWords } = require("../runtime/sdk/multilingual-tokenizer.js");

function entryPreview(text, maxLen = 200) {
  if (!text || typeof text !== "string") return "";
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= maxLen ? clean : clean.substring(0, maxLen).trimEnd() + "…";
}

// ===================================================================
// KEYWORD CONTEXT — 800+800 centered window around ALL matches
// ===================================================================
function keywordContext(text, keywords, opts = {}) {
  if (!text) return "";
  // Type safety — semantic results may pass non-string values (arrays, objects)
  if (typeof text !== "string") text = JSON.stringify(text);
  if (typeof keywords !== "string") keywords = String(keywords || "");
  const requireHit = opts.requireHit === true; // A3: map mode — no hit = no content dump
  const beforeWindow = opts.before || 800;
  const afterWindow = opts.after || 800;

  const lowerText = text.toLowerCase();
  const terms = keepWords(extractWords(keywords.toLowerCase()), 2);

  // Find ALL keyword positions
  const positions = [];
  for (const term of terms) {
    let idx = 0;
    while ((idx = lowerText.indexOf(term, idx)) !== -1) {
      positions.push(idx);
      idx += term.length;
    }
  }

  if (positions.length === 0) {
    // A3: no keyword hit — map mode returns nothing (caller uses _entryPreview);
    // legacy mode (no requireHit) keeps old behaviour for compatibility
    if (requireHit) return "";
    return text.substring(0, beforeWindow + afterWindow) + (text.length > beforeWindow + afterWindow ? "..." : "");
  }

  // Build windows around each match, merge overlapping
  positions.sort((a, b) => a - b);
  const windows = [];
  for (const pos of positions) {
    const start = Math.max(0, pos - beforeWindow);
    const end = Math.min(text.length, pos + keywords.length + afterWindow);
    // Check if overlaps with last window
    if (windows.length > 0 && start <= windows[windows.length - 1].end) {
      windows[windows.length - 1].end = Math.max(windows[windows.length - 1].end, end);
    } else {
      windows.push({ start, end });
    }
  }

  // Extract text from merged windows
  const snippets = windows.map((w) => {
    let snippet = "";
    if (w.start > 0) snippet += "...";
    snippet += text.substring(w.start, w.end);
    if (w.end < text.length) snippet += "...";
    return snippet;
  });

  // [2026-09-23] Token-efficiency: high keyword density caused overlapping
  // windows to chain-merge into a FULL-TEXT dump (measured 23K chars for one
  // session). Cap total snippet length so map entries stay pointers; the
  // full original remains one memory_read away. Zero information loss —
  // only injection size is bounded.
  const joined = snippets.join("\n[...]\n");
  const maxTotal = opts.maxTotal || 500;
  if (joined.length > maxTotal) {
    return joined.substring(0, maxTotal).trimEnd() + "…";
  }
  return joined;
}

// ===================================================================
// HELPER METHODS
// ===================================================================
function truncate(text, maxLen) {
  if (!text) return "";
  text = String(text).replace(/\n/g, " ").trim();
  return text.length > maxLen ? text.substring(0, maxLen) + "..." : text;
}

function groupByTimePeriod(sessions) {
  const groups = {};
  const now = new Date();
  // [Bible §5 2026-11-09] The old try/catch was unreachable: new Date() never
  // throws — a malformed s.date yields Invalid Date, NaN diffDays, every
  // comparison false, and the session silently landed in "Older". Detect the
  // real failure (NaN) instead, place it in "Unknown date", and warn once.
  let dateParseFailures = 0;

  for (const s of sessions) {
    let period;
    if (!s.date) {
      period = "Unknown date";
    } else {
      const d = new Date(s.date + "T00:00:00");
      const diffDays = Math.floor((now - d) / 86400000);
      if (Number.isNaN(diffDays)) {
        dateParseFailures++;
        period = "Unknown date";
      } else if (diffDays <= 0) period = "Today";
      else if (diffDays === 1) period = "Yesterday";
      else if (diffDays <= 7) period = "This week";
      else if (diffDays <= 30) period = "This month";
      else if (diffDays <= 90) period = "Last 3 months";
      else period = "Older";
    }
    if (!groups[period]) groups[period] = [];
    groups[period].push(s);
  }
  if (dateParseFailures) {
    console.warn(
      "[DCI:Tools] groupByTimePeriod: " +
        dateParseFailures +
        " session(s) had unparseable date(s) — grouped under 'Unknown date'",
    );
  }
  return groups;
}

module.exports = { entryPreview, keywordContext, truncate, groupByTimePeriod };
