// [FIX-A rel-date-anchor-2026-11-05] Deterministic relative-date anchoring
// for MEMORY TEXT THAT IS INJECTED INTO THE PROMPT.
//
// WHY: the QA layer received raw session snippets like
//     "Session: … | Date: 2023-05-25 (3 years ago)  User: … going camping next month"
// The phrase "next month" carried NO anchor, so the model resolved it against
// the WALL CLOCK (November) and answered "November 2023" while LoCoMo gold was
// "June 2023". Facts already got anchored (fact-extractor _resolveRelativeDate)
// but raw turn text did not — this module closes that hole.
//
// CONTRACT:
//   - Pure + deterministic. NO Date.now(), no wall-clock reads.
//   - Anchored to the SESSION date supplied by the caller.
//   - Idempotent: a phrase already followed by "(= YYYY-MM-DD)" is untouched.
//   - Only appends the resolved date; original wording is preserved so the
//     model still reads natural language.
"use strict";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WORDNUM = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  a: 1,
  an: 1,
};

function toNum(w) {
  if (!w) return NaN;
  const s = String(w).toLowerCase();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return WORDNUM[s] !== undefined ? WORDNUM[s] : NaN;
}

function parseISO(d) {
  const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return isNaN(dt.getTime()) ? null : dt;
}

const addDays = (d, n) => {
  const x = new Date(d.getTime());
  x.setUTCDate(x.getUTCDate() + n);
  return x;
};
const addMonths = (d, n) => {
  // Clamp day to end-of-month so 31 Jan + 1mo never rolls into March.
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const day = d.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last)));
};
const fmt = (d) => d.toISOString().slice(0, 10);

// Most recent PAST occurrence of a weekday (never "today"): "last Friday".
function lastWeekday(anchor, targetIdx) {
  let diff = (anchor.getUTCDay() - targetIdx + 7) % 7;
  if (diff === 0) diff = 7;
  return addDays(anchor, -diff);
}

// Parse a literal date inside text: "17 July 2023" / "July 17, 2023" / "17 July".
function parseLiteralDate(str, fallbackYear) {
  const s = String(str || "");
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-11) ──────────
  // Flagged for star-height 2 (the `\s+` / `\s*` pair). MEASURED on 5
  // adversarial shapes (letter flood, letter-then-comma, whitespace flood,
  // near-miss with no year, parenthesised letters) at doubling sizes
  // 1k->16k units (inputs to 16KB), best-of-3: worst doubling ratio x1.96,
  // worst absolute 0.0098ms = LINEAR. Bounded because the day head `\d{1,2}`
  // is FIXED-WIDTH and the required `\s+` makes the match SUCCEED at the
  // first start position on a letter flood, so the engine never re-scans;
  // every nested quantifier sits over a disjoint atom (digit / letter /
  // comma / space). Input is one already-extracted date fragment.
  // RE-MEASURE before removing.
  /* eslint-disable-next-line security/detect-unsafe-regex */
  let m = s.match(/(\d{1,2})\s+([A-Za-z]+),?\s*(\d{4})?/);
  if (m) {
    const mi = MONTHS.indexOf(m[2].toLowerCase());
    if (mi >= 0) {
      const y = m[3] ? +m[3] : fallbackYear;
      if (!y) return null;
      return new Date(Date.UTC(y, mi, +m[1]));
    }
  }
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-11) ──────────
  // Hardened, not suppressed. The unbounded `[A-Za-z]+` head let the greedy
  // class swallow an entire letter run and then backtrack it at EVERY one of
  // O(n) start positions (the trailing `\s+` is required, so a letter-only run
  // can never satisfy it) = O(n^2). MEASURED worst doubling ratio x4.26 at
  // 2k->16k units (113.7ms at 16KB); a `{3,9}` bound makes it x2.00 (0.28ms
  // at 16KB, ~400x faster). A month token is 3-9 chars, so the bound is also
  // semantically exact: `september`/`sept`/`may` all still match, and any
  // 10+ letter word was already rejected downstream by MONTHS.indexOf().
  // Parity verified on 10 date shapes (identical captures).
  /* eslint-disable-next-line security/detect-unsafe-regex */
  m = s.match(/([A-Za-z]{3,9})\s+(\d{1,2}),?\s*(\d{4})?/);
  if (m) {
    const mi = MONTHS.indexOf(m[1].toLowerCase());
    if (mi >= 0) {
      const y = m[3] ? +m[3] : fallbackYear;
      if (!y) return null;
      return new Date(Date.UTC(y, mi, +m[2]));
    }
  }
  return null;
}

// Ordered so the most specific pattern wins (before-N-date beats plain "before").
const RULES = [
  // "[two] weekends before 17 July 2023" / "week before 6 July 2023"
  {
    // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-11) ─────────
    // Flagged for star-height 2 across the nested date alternation. MEASURED
    // on 6 adversarial shapes (prefixed letter flood, prefixed digit flood,
    // letter+space, bare letter flood, letter-then-digit, yearless year
    // flood) at doubling sizes 1k->16k units (to 16KB), best-of-3: worst
    // doubling ratio x2.01, worst absolute 0.0364ms = LINEAR. Bounded because
    // each branch is a fixed skeleton (`\d{1,2}\s+[A-Za-z]+,?\s*\d{4}`)
    // whose atoms are disjoint (digit / letter / comma / space), so no input
    // admits two different splits of the same characters. Input is a single
    // sentence. RE-MEASURE before removing.
    /* eslint-disable-next-line security/detect-unsafe-regex */
    rx: /\b((?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(weekends?|weeks?)\s+before\s+((?:\d{1,2}\s+[A-Za-z]+,?\s*\d{4})|(?:[A-Za-z]+\s+\d{1,2},?\s*\d{4}))/gi,
    resolve: (m, anchor) => {
      const n = m[1] ? toNum(m[1].trim()) : 1;
      if (isNaN(n)) return null;
      const base = parseLiteralDate(m[3], anchor.getUTCFullYear());
      return base ? addDays(base, -7 * n) : null;
    },
  },
  // [weekday-before-literal 2026-11-05] "the friday before 15 July 2023"
  // WHY: gold answers in Cat2 use this shape; without a rule the phrase reached
  // the model raw and it collapsed to the literal date ("July 15") instead of
  // shifting back to the named weekday. Live evidence: "adoption meeting"
  // gold "The friday before 15 July 2023" -> answer "July 15, 2023".
  {
    rx: /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+before\s+((?:\d{1,2}\s+[A-Za-z]+,?\s*\d{4})|(?:[A-Za-z]+\s+\d{1,2},?\s*\d{4}))/gi,
    resolve: (m, anchor) => {
      const idx = DAYS.indexOf(m[1].toLowerCase());
      if (idx < 0) return null;
      const base = parseLiteralDate(m[2], anchor.getUTCFullYear());
      if (!base) return null;
      let diff = (base.getUTCDay() - idx + 7) % 7;
      if (diff === 0) diff = 7; // "before" is strict
      return addDays(base, -diff);
    },
  },
  // "the day before 15 July 2023"
  {
    rx: /\bday\s+before\s+((?:\d{1,2}\s+[A-Za-z]+,?\s*\d{4})|(?:[A-Za-z]+\s+\d{1,2},?\s*\d{4}))/gi,
    resolve: (m, anchor) => {
      const base = parseLiteralDate(m[1], anchor.getUTCFullYear());
      return base ? addDays(base, -1) : null;
    },
  },
  // "next month" / "last month" / "this month"
  {
    rx: /\b(next|last|this)\s+month\b/gi,
    resolve: (m, anchor) => {
      const k = m[1].toLowerCase();
      return k === "this" ? anchor : addMonths(anchor, k === "next" ? 1 : -1);
    },
  },
  // "next year" / "last year" / "this year"
  {
    rx: /\b(next|last|this)\s+year\b/gi,
    resolve: (m, anchor) => {
      const k = m[1].toLowerCase();
      const y = anchor.getUTCFullYear() + (k === "next" ? 1 : k === "last" ? -1 : 0);
      return new Date(Date.UTC(y, anchor.getUTCMonth(), anchor.getUTCDate()));
    },
  },
  // "next week" / "last week" / "this week"
  {
    rx: /\b(next|last|this)\s+week\b/gi,
    resolve: (m, anchor) => {
      const k = m[1].toLowerCase();
      return addDays(anchor, k === "next" ? 7 : k === "last" ? -7 : 0);
    },
  },
  // "next weekend" / "last weekend" / "this weekend"
  {
    rx: /\b(next|last|this)\s+weekend\b/gi,
    resolve: (m, anchor) => {
      const k = m[1].toLowerCase();
      if (k === "last") {
        const back = (anchor.getUTCDay() - 6 + 7) % 7 || 7;
        return addDays(anchor, -back);
      }
      const fwd = (6 - anchor.getUTCDay() + 7) % 7 || 7;
      return addDays(anchor, fwd);
    },
  },
  // [FIX 2026-11-08] "two weekends ago" / "a weekend ago" / "one weekend ago"
  // WHY: "weekends" contains "week" but the plain "N weeks ago" regex
  // (\d+|one|…)\s+(days?|weeks?|…)\s+ago never matched it, so the phrase
  // reached the model UNANCHORED and it answered with a wrong sibling
  // instance (LoCoMo conv-26 Q35: camping "two weekends ago" @ session
  // 2023-07-17 — gold is the weekend of 8-9 Jul, model picked the s4
  // instance). Semantics mirror "last weekend": count back n full weekends
  // from the most recent PAST Saturday (strict — anchor day never counts).
  {
    rx: /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s+weekends?\s+ago\b/gi,
    resolve: (m, anchor) => {
      const n = toNum(m[1]);
      if (isNaN(n) || n < 1) return null;
      const back = (anchor.getUTCDay() - 6 + 7) % 7 || 7; // days since last Saturday
      return addDays(addDays(anchor, -back), -7 * (n - 1));
    },
  },
  // "yesterday" / "today" / "tomorrow" / "last night"
  {
    rx: /\b(yesterday|today|tomorrow|last night)\b/gi,
    resolve: (m, anchor) => {
      const k = m[1].toLowerCase();
      if (k === "today") return anchor;
      if (k === "tomorrow") return addDays(anchor, 1);
      return addDays(anchor, -1);
    },
  },
  // "two days ago" / "3 weeks ago" / "a year ago" / "5 months ago"
  {
    rx: /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s+(days?|weeks?|months?|years?)\s+ago\b/gi,
    resolve: (m, anchor) => {
      const n = toNum(m[1]);
      if (isNaN(n)) return null;
      const unit = m[2].toLowerCase();
      if (unit.startsWith("day")) return addDays(anchor, -n);
      if (unit.startsWith("week")) return addDays(anchor, -7 * n);
      if (unit.startsWith("month")) return addMonths(anchor, -n);
      return new Date(Date.UTC(anchor.getUTCFullYear() - n, anchor.getUTCMonth(), anchor.getUTCDate()));
    },
  },
  // "last Friday" / "last Saturday"
  {
    rx: /\b(last|next)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi,
    resolve: (m, anchor) => {
      const idx = DAYS.indexOf(m[2].toLowerCase());
      if (idx < 0) return null;
      if (m[1].toLowerCase() === "last") return lastWeekday(anchor, idx);
      const fwd = (idx - anchor.getUTCDay() + 7) % 7 || 7;
      return addDays(anchor, fwd);
    },
  },
];

const ALREADY_ANCHORED = /^\s*\(=\s*\d{4}-\d{2}-\d{2}\)/;

/**
 * Anchor every relative time phrase in `text` to `sessionDate` (YYYY-MM-DD).
 * Returns the text with "(= YYYY-MM-DD)" appended after each resolved phrase.
 * Text is returned unchanged when the date is missing/unparseable.
 */
function anchorRelativeDates(text, sessionDate) {
  const src = typeof text === "string" ? text : "";
  const anchor = parseISO(sessionDate);
  if (!src || !anchor) return src;

  let out = src;
  let resolveFailures = 0;
  let lastResolveErr = null;
  for (const rule of RULES) {
    // Fresh regex per rule — lastIndex is stateful on a shared /g instance.
    const rx = new RegExp(rule.rx.source, rule.rx.flags);
    let m;
    let guard = 0;
    while ((m = rx.exec(out)) !== null && guard++ < 200) {
      const after = out.slice(m.index + m[0].length);
      if (ALREADY_ANCHORED.test(after)) continue; // idempotent
      let ev = null;
      try {
        ev = rule.resolve(m, anchor);
      } catch (err) {
        // [FIX silent-catch 2026-11-09] was `catch (_)` — a broken rule left
        // the phrase UNANCHORED in the prompt with zero voice (the exact
        // hole FIX-A exists to close). Fail-open behaviour unchanged;
        // failures counted + warned once after the loop, no per-phrase spam.
        resolveFailures++;
        lastResolveErr = err;
        ev = null;
      }
      if (!ev || isNaN(ev.getTime())) continue;
      const stamp = " (= " + fmt(ev) + ")";
      const insertAt = m.index + m[0].length;
      out = out.slice(0, insertAt) + stamp + out.slice(insertAt);
      rx.lastIndex = insertAt + stamp.length;
    }
  }
  if (resolveFailures > 0) {
    // Once-per-call summary (counter-capture form; no per-phrase spam).
    console.warn(
      "[DCI:RelDateAnchor] " + resolveFailures + " resolve failure(s), phrases left unanchored; last error:",
      (lastResolveErr && lastResolveErr.message) || lastResolveErr,
    );
  }
  return out;
}

module.exports = { anchorRelativeDates, parseLiteralDate, MONTHS };
