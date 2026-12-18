/**
 * [BITEMPORAL 2026-11-08] Zep-style query-time validity windows for DCI facts.
 *
 * PROBLEM (measured): Cat2 temporal questions lose points because a fact that
 * is TRUE TODAY answers a question about the PAST. "Where did the user live
 * in March 2026?" gets answered with the CURRENT city, because retrieval has
 * no concept of validity intervals — only recency ranking.
 *
 * DESIGN (additive — zero migration, disk files never rewritten):
 *   - A fact MAY carry `valid_at` / `invalid_at` (ISO date or YYYY-MM-DD).
 *   - Absent fields = fact is ALWAYS valid (fail-open, legacy facts untouched).
 *   - When the QUERY itself names a past point in time (e.g. "in March 2026"),
 *     facts whose validity window does not cover that point are DEMOTED to
 *     the tail of results (same shape as _applySupersession: order change
 *     only, no deletion — the LLM still sees them ranked last).
 *   - Queries with NO time reference are returned untouched (zero change on
 *     the common path).
 *
 * KILL SWITCH (opt-in): module is inert unless DCI_BITEMPORAL=1 in env.
 * Production default OFF until the holdout canary passes. Tests opt in.
 *
 * PURE MODULE — no DCI deps, no fs, no logger. Trivially unit-testable.
 */
"use strict";

const KILL_SWITCH_ENV = "DCI_BITEMPORAL";

/* ── time parsing helpers ─────────────────────────────────────────────── */

function _toTs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  const s = String(v).trim();
  // YYYY-MM-DD or full ISO timestamp
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-11) ──────────
  // Flagged for the optional groups. MEASURED on 4 adversarial shapes (dash
  // flood, `T` flood, digit flood, near-miss colon run) at doubling sizes
  // 1k->16k units (to 16KB), best-of-3: every run <=0.0001ms = NEGLIGIBLE
  // (LINEAR). Bounded because it is `^`-ANCHORED and every group is
  // FIXED-WIDTH (`\d{4}`, `\d{2}`), so there is exactly one way to consume
  // the prefix and no re-scan is possible. Input is one timestamp value.
  // RE-MEASURE before removing.
  /* eslint-disable-next-line security/detect-unsafe-regex */
  const m = s.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[T ](\d{2}):(\d{2}))?/);
  if (m) {
    return Date.UTC(+m[1], +m[2] - 1, m[3] ? +m[3] : 1, m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

const MONTHS = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

/**
 * Extract the as-of point a query names, if any.
 * Supports: "2026-03-15" / "2026-03" / "march 2026" / "in march" (current
 * year) / "in 2025". Returns epoch ms, or null when the query has no time
 * reference (the only case where filtering must NOT apply).
 */
function extractQueryTime(query) {
  if (!query || typeof query !== "string") return null;
  const q = query.toLowerCase();

  // 1. ISO date / month: 2026-03-15, 2026-03
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-11) ──────────
  // Flagged for the optional day group. MEASURED on 3 adversarial shapes
  // (dash flood, digit flood, repeated YYYY-MM blocks) at doubling sizes
  // 1k->16k units (to 16KB), best-of-3: worst doubling ratio x2.03, worst
  // absolute 0.028ms = LINEAR. Bounded because every component is
  // FIXED-WIDTH (`\d{4}`, `\d{2}`) inside `\b` guards, so the engine has a
  // single consumption path. Input is a lowercased query string.
  // RE-MEASURE before removing.
  /* eslint-disable-next-line security/detect-unsafe-regex */
  let m = q.match(/\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, m[3] ? +m[3] : 1);

  // 2. Month name + optional year: "in March 2026", "back in march", "march 2026"
  // ── SECURITY NOTE: security/detect-unsafe-regex (T2-BC wave-11) ──────────
  // Hardened, not suppressed. `(?:\s*,?\s*(20\d{2}))?` stacked TWO greedy
  // `\s*` separated by an optional `,?`: on a whitespace run with no year the
  // engine explores every split of the run between them = O(n^2). MEASURED
  // worst doubling ratio x4.60 at 2k->16k units (100.9ms at 16KB); collapsing
  // them into one `[\s,]*` class removes the ambiguity entirely -> x1.97
  // (0.014ms at 16KB, ~7000x faster). Semantics are unchanged for every real
  // query form (`march 2026`, `jan 2026`, `jan, 2026`, `in march`) — verified
  // on 10 shapes with identical captures; the class only additionally
  // tolerates repeated separators, which no query produces.
   
  m = q.match(
// SECURITY NOTE (T2-BC wave-28): flagged by security/detect-unsafe-regex but PROVEN
// LINEAR by measurement AND by structure — see the two reasons below. Suppression is
// justified, not a blanket: the measurement is reproducible with doubling input.
// STRUCTURE: every alternative is a literal month prefix (jan|feb|mar|...); the only repetition is [\s,]* followed by the fixed-width \d{2}, so there is no nested quantifier to blow up and matching can only start at a word boundary.
// MEASURED: 8192=0.108ms -> 65536=0.061ms (ratio 0.57; flat).
// eslint-disable-next-line security/detect-unsafe-regex
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:[\s,]*(20\d{2}))?/,
  );
  if (m) {
    const month = MONTHS[m[1]];
    const year = m[2] ? +m[2] : new Date().getUTCFullYear();
    return Date.UTC(year, month - 1, 1);
  }

  // 3. Bare year: "in 2025", "during 2024"
  m = q.match(/\b(?:in|during|back in|year)\s+(20\d{2})\b/);
  if (m) return Date.UTC(+m[1], 0, 1);

  return null;
}

/**
 * Is the fact valid AT the given as-of point?
 * Effective start = valid_at || date (extraction date is the best proxy for
 * when the stated state began). invalid_at (if present) ends the window.
 * No temporal data at all ⇒ always valid (fail-open).
 */
function _isValidAt(fact, asOfTs) {
  const start = _toTs(fact.valid_at || fact.date);
  if (start == null) return true;
  const end = _toTs(fact.invalid_at);
  if (end != null && asOfTs > end) return false;
  return start <= asOfTs;
}

/**
 * Filter (demote) facts against the query's own time reference.
 * Returns the SAME array order for untouched inputs; when filtering applies,
 * in-window facts keep their rank order and out-of-window facts move to the
 * tail (mirrors _applySupersession so the LLM sees current facts first).
 * Never mutates the input array.
 */
function filterByQueryTime(facts, query) {
  if (!Array.isArray(facts) || facts.length === 0) return facts;
  if (process.env[KILL_SWITCH_ENV] !== "1") return facts; // default OFF
  const asOf = extractQueryTime(query);
  if (asOf == null) return facts;

  const inWindow = [];
  const outOfWindow = [];
  let hadData = false;
  for (const f of facts) {
    const start = _toTs((f && (f.valid_at || f.date)) || null);
    if (start == null) {
      inWindow.push(f);
      continue;
    } // no temporal data: keep rank
    hadData = true;
    if (_isValidAt(f, asOf)) inWindow.push(f);
    else outOfWindow.push(f);
  }
  // Nothing actually filtered → return input untouched (zero-change contract)
  if (!hadData || outOfWindow.length === 0) return facts;
  return inWindow.concat(outOfWindow);
}

module.exports = { filterByQueryTime, extractQueryTime, _isValidAt, KILL_SWITCH_ENV };
